// R4.1 / R4.2：玄武派活、改待确认卡片的两个工具。全部为构造数据。
import { expect, test } from "bun:test";
import { autonomyFixture, type AutonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { listBrainEvents } from "./brainLedger.ts";
import { createPiDispatchPlanTools } from "./dispatchPlanTool.ts";
import { PI_BRAIN_WRITE_TOOL_NAMES } from "./brainToolNames.ts";

const setup = autonomyFixture("xuanwu-dispatch-plan-");
const PLAN = { title: "修导出按钮", body: "修复导出并加回归测试", project_id: "demo-project", provider: "codex", acceptance: "导出成功，回归通过" };

async function call(f: AutonomyFixture, name: string, input: Record<string, unknown>) {
  const tool = createPiDispatchPlanTools(f.db, { source: "runner_chat" }).find((item) => item.name === name)!;
  const result = await tool.execute("t", input as never, undefined, undefined, {} as never);
  return { details: result.details as Record<string, any>, text: (result.content[0] as { text: string }).text };
}
const issues = (f: AutonomyFixture) => f.db.sqlite.query("select id from issues").all();

test("工具只在对话里有；分拣与收件箱审议拿不到；创建时不碰数据库", async () => {
  const f = await setup();
  expect(createPiDispatchPlanTools(f.db, { source: "runner_chat" }).map((tool) => tool.name)).toEqual([...PI_BRAIN_WRITE_TOOL_NAMES]);
  expect(createPiDispatchPlanTools(f.db, { source: "inbox_triage_review" })).toEqual([]);
  expect(createPiDispatchPlanTools({} as never).length).toBe(2);
});

test("dispatch_start 直接建任务并入队开工，启动项目循环，账本记一行（用户 2026-11-19 定：不再出计划卡）", async () => {
  const f = await setup();
  f.db.sqlite.run("update projects set provider='codex'");
  const started: string[] = [];
  const tool = createPiDispatchPlanTools(f.db, { source: "runner_chat", onIssueEnqueued: (id) => started.push(id) }).find((item) => item.name === "dispatch_start")!;
  const result = await tool.execute("t", PLAN as never, undefined, undefined, {} as never);
  const details = result.details as Record<string, any>;
  expect(details).toMatchObject({ ok: true, project_id: "demo-project" });
  const issue = f.db.sqlite.query<{ status: string; title: string; description: string }, [number]>("select status, title, description from issues where id=?").get(details.issue_id)!;
  expect(issue).toMatchObject({ status: "todo", title: "修导出按钮" });
  expect(issue.description).toContain("验收：导出成功，回归通过");
  expect(started).toEqual(["demo-project"]);
  expect(f.db.sqlite.query("select * from app_plans").all()).toEqual([]);
  expect(listBrainEvents(f.db, { origin: "owner_turn" }).map((event) => [event.kind, event.subject_ref]))
    .toEqual([["dispatch_started", `issue:${details.issue_id}`]]);
});

test("dispatch_start 项目不存在时返回原因，不建任何东西", async () => {
  const f = await setup();
  const before = issues(f).length;
  const { details } = await call(f, "dispatch_start", { ...PLAN, project_id: "nope" });
  expect(details).toEqual({ ok: false, message: "计划需要一个已存在的项目" });
  expect(issues(f)).toHaveLength(before);
});

test("proposal_revise 只能改这类卡片允许的字段", async () => {
  const f = await setup();
  const reply = f.inboxProposal({ type: "message.reply_draft" });
  const rejected = await call(f, "proposal_revise", { proposal_id: reply.id, project_id: "demo-project" });
  expect(rejected.details.ok).toBe(false);
  expect(rejected.details.message).toContain("只能改：draft");
  const revised = await call(f, "proposal_revise", { proposal_id: reply.id, draft: "好的，周五前给你" });
  expect(revised.details.ok).toBe(true);
  expect(getActionProposal(f.db, reply.id)!.actions[0]!.payload.draft).toBe("好的，周五前给你");
  expect(listBrainEvents(f.db, { origin: "owner_turn" }).map((event) => event.kind)).toEqual(["proposal_revised"]);
});

test("proposal_revise：卡片已处理、不存在时只回一句话", async () => {
  const f = await setup();
  const reminder = f.inboxProposal();
  f.db.sqlite.run("update pi_action_proposals set status='rejected' where id=?", [reminder.id]);
  expect((await call(f, "proposal_revise", { proposal_id: reminder.id, title: "x" })).details)
    .toEqual({ ok: false, message: "这张卡片已处理，不能再改" });
  expect((await call(f, "proposal_revise", { proposal_id: "nope", title: "x" })).details)
    .toEqual({ ok: false, message: "没有 id 为 nope 的卡片" });
  expect((await call(f, "proposal_revise", { proposal_id: reminder.id })).details.ok).toBe(false);
});
