import { expect, test } from "bun:test";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { approveActionProposal, getActionProposal, listActionProposals, updateActionProposalActions } from "../../db/repositories/pi/actionProposals.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { buildTriageJob } from "./inboxScheduler.ts";
import { runInboxTriage } from "./triageRunner.ts";
import { withdrawNoticeText } from "./inboxWithdraw.ts";

// 全部为构造数据。复现 2026-12-14 孟浩：先报对齐问题（建了排查任务），过几分钟说「没事 先这样吧，麻烦后续推下正式」。
const database = useTestDatabase("inbox-withdraw-");
type Output = { decisions: Record<string, unknown>[]; summary: string };

async function say(db: RunnerDatabase, key: string, at: string, text: string, output: (refs: string[], prompt: string) => Output) {
  const stored = ingestInboxEvent(db, { type: "event", id: key, occurred_at: at, chat: { key: "c1", type: "direct", label: "同事A" }, thread_key: "",
    sender: { key: "u1", name: "同事A" }, is_self: false, text, truncated: false, reply_target: { chat: "c1" }, hints: {}, url: null },
  { source: "im", selfIds: ["me"], now: new Date(at) });
  if (stored.status !== "stored") throw new Error(stored.status);
  let prompt = "";
  await runInboxTriage(db, buildTriageJob(db, getInboxChat(db, stored.inboxChatId)!, new Date(at)), new AbortController().signal, {
    model: async (input) => {
      prompt = JSON.stringify(input);
      return { output: output([`e${stored.eventId}`], prompt), model: "fake" };
    },
    now: () => new Date(at), rules: { compiled: "", hash: "" }
  });
  return prompt;
}

/** 报问题 → 建排查卡 → 用户点了建任务（还没开跑或已在跑）。 */
async function reported(issueStatus: "triage" | "in_progress") {
  const db = await database();
  insertProject(db);
  await say(db, "m1", "2026-12-14T09:09:04.000Z", "页面撤回居中后推上去还是居中，怎么回事", (refs) => ({ decisions: [{
    event_refs: refs, conclusion: "triage_issue", reason: "排查对齐", risk: "low", confidence: 0.9,
    issue: { title: "排查对齐样式", body: "排查", project_id: "demo", project_confidence: 0.95 }
  }], summary: "排查" }));
  const proposal = listActionProposals(db)[0]!;
  db.sqlite.run("insert into issues(project_id,title,description,status,created_at,updated_at) values('demo','排查对齐样式','排查',?,'2026-12-14T09:09:21Z','2026-12-14T09:09:21Z')", [issueStatus]);
  const issueId = db.sqlite.query<{ id: number }, []>("select max(id) id from issues").get()!.id;
  approveActionProposal(db, proposal.id, "user:mobile");
  updateActionProposalActions(db, proposal.id, proposal.actions.map((action) => ({ ...action, result: { id: issueId } })));
  return { db, issueId, proposalId: proposal.id };
}

const release = (withdraw: Record<string, unknown>[] | undefined) => (refs: string[]): Output => ({ decisions: [{
  event_refs: refs, conclusion: "triage_issue", reason: "推正式", risk: "high", confidence: 0.87,
  issue: { title: "发布正式", body: "app-dev 合到 main 发布", project_id: "demo", project_confidence: 1 }, ...(withdraw ? { withdraw } : {})
}], summary: "推正式" });

const issueStatus = (db: RunnerDatabase, id: number) => db.sqlite.query<{ status: string }, [number]>("select status from issues where id=?").get(id)!.status;
const withdrawals = (db: RunnerDatabase) => db.sqlite.query<{ payload_json: string }, []>("select payload_json from pi_action_events where event_type='inbox.withdrawn'").all()
  .map((row) => JSON.parse(row.payload_json) as { cancelled: number[]; running: number[]; reason: string });

test("the model sees open items numbered with their issue, and its withdraw cancels a task that has not started", async () => {
  const { db, issueId } = await reported("triage");
  const prompt = await say(db, "m2", "2026-12-14T09:13:11.000Z", "没事 其实也还可以 先这样吧 麻烦后续推下正式",
    release([{ ref: "o1", reason: "同事A说对齐效果可以接受，不用查了" }]));
  expect(prompt).toContain(`o1 triage_issue（已建工单 #${issueId} triage）`);
  expect(issueStatus(db, issueId)).toBe("cancelled");
  expect(db.sqlite.query("select count(*) n from issue_events where issue_id=? and type='issue.inbox_withdrawn.v1'").get(issueId)).toEqual({ n: 1 });
  expect(withdrawals(db)).toMatchObject([{ cancelled: [issueId], running: [], reason: "同事A说对齐效果可以接受，不用查了" }]);
  // 新的推正式结论照常出卡。
  expect(listActionProposals(db).filter((item) => item.status === "proposed")).toHaveLength(1);
});

test("a running task is left alone and the user is told; no withdraw means nothing changes", async () => {
  const running = await reported("in_progress");
  await say(running.db, "m2", "2026-12-14T09:13:11.000Z", "没事 先这样吧", release([{ ref: "o1", reason: "对方说先这样" }]));
  expect(issueStatus(running.db, running.issueId)).toBe("in_progress");
  expect(withdrawals(running.db)).toMatchObject([{ cancelled: [], running: [running.issueId] }]);

  // 是否撤由模型判断：同样的话，模型没给 withdraw 就什么都不动。
  const kept = await reported("triage");
  await say(kept.db, "m2", "2026-12-14T09:13:11.000Z", "没事 先这样吧", release(undefined));
  expect(issueStatus(kept.db, kept.issueId)).toBe("triage");
  expect(withdrawals(kept.db)).toEqual([]);
});

test("a withdraw ref that was not shown to the model is dropped", async () => {
  const { db, issueId, proposalId } = await reported("triage");
  await say(db, "m2", "2026-12-14T09:13:11.000Z", "推下正式", release([{ ref: "o9", reason: "x" }]));
  expect(issueStatus(db, issueId)).toBe("triage");
  expect(getActionProposal(db, proposalId)!.status).toBe("approved");
});

test("the notice says what was cancelled and what was left running", () => {
  expect(withdrawNoticeText("同事A", "对齐效果可以接受，不用查了", { cancelled: [1286], running: [], cards: 0 }))
    .toBe("同事A说不用了：对齐效果可以接受，不用查了。已撤掉还没开始的任务 #1286，不对的话跟我说，我再恢复。");
  expect(withdrawNoticeText("同事A", "先这样", { cancelled: [], running: [7], cards: 0 })).toContain("任务 #7 已经在做，我没停");
  expect(withdrawNoticeText("同事A", "先这样", { cancelled: [], running: [], cards: 0 })).toBe("");
});
