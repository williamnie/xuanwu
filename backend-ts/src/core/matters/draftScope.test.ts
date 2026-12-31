import { afterEach, expect, test } from "bun:test";
import { bench, type Bench } from "../exam/bench.ts";
import { buildTools } from "../tools.ts";
import { viewText } from "../view.ts";

let b: Bench;
afterEach(() => b?.dispose());

async function delivered(kind: "code" | "research" = "code") {
  b = await bench({ changes: {} as never });
  const { core, clock } = b, db = core.store, at = clock.now();
  const task = kind === "code" ? "请部署 DEV" : "查一下 STAGING 是什么意思";
  const request = await b.turn("other", task, { name: "P1" });
  core.requester.bindTurn(request);
  core.requester.bindJob(17, { turn: request.id });
  db.insert("jobs", { id: 17, kind, task, by_owner: 1, state: "done", started_at: at, ended_at: at,
    result: kind === "research" ? "STAGING 是预发环境。" : "已部署" });
  if (kind === "code") {
    const identity = { delivery_id: "d17", rev: 1, attempt_id: "a17", candidate_id: "c17", created_at: at };
    const head = "a".repeat(40);
    db.insert("deliveries", { ...identity, job_id: 17, kind: "change", source_key: "change:chat:A99",
      version: 4, phase: "delivered", updated_at: at, outcome_json: JSON.stringify({ live: true, items: [] }),
      request_json: JSON.stringify({ source: "chat", target: { nodeId: "local", cwd: "/fixture" }, act: "A99",
        task, original: task, dispatch: "deploy", limit: "deploy", from: { byOwner: true }, args: {} }) });
    db.insert("delivery_attempts", { ...identity, node_id: "local", job_ref: "J17", state: "delivered", updated_at: at,
      receipt_json: JSON.stringify({ agent: "codex", thread: "fixture", ok: true, said: "已交付" }) });
    db.insert("delivery_candidates", { ...identity, snapshot_json: JSON.stringify({ head, paths: [], commits: [{ oid: head }] }) });
  }
  const result = await b.turn("result", "结果已核实", { followsUp: true, name: "活 J17" });
  result.channel = result.mails[0].channel = kind;
  viewText(core, result);
  const progress = () => db.get("select progress from matter_obligations")?.progress;
  expect(progress()).toBe("delivered");
  async function draft(reply_text: string, legacy = false) {
    const tool = buildTools(core).find(t => t.name === (legacy ? "tell_owner" : "draft_reply"))!;
    const args = { text: "结果已核实，请确认回复", reply_text, ...(legacy ? { reply: "draft" } : {}) };
    await tool.execute("draft", args as never, undefined, undefined, undefined as never);
  }
  return { core, db, progress, draft };
}

for (const [text, legacy] of [
  ["收到，晚点把结果发你。", false],
  ["收到，已经在排队，稍后告诉你结果。", true],
  ["收到", true],
  ["a".repeat(40), false],
  ["提交号：aaaaaaa", true],
  ["STAGING 已部署，请验收。", false],
  ["DEV 和 STAGING 都已部署。", true],
  ["已部署到预发环境。", true],
  ["DEV 已部署，版本 bbbbbbb。", false],
] as const) test(`R02/R34 已验 DEV 后不把这份草稿当作结果通知：${text}`, async () => {
  const { core, db, progress, draft } = await delivered();
  await draft(text, legacy);
  expect(core.gate.open()).toHaveLength(0);
  expect(db.all("select * from matter_sends")).toHaveLength(0);
  expect(db.get("select state from matters")?.state).toBe("open");
  expect(progress()).toBe("delivered");
  expect(b.world.effects()).toHaveLength(0);
  await draft("DEV 已部署，版本 aaaaaaa，请验收。");
  expect(core.gate.open()).toHaveLength(1);
});

for (const [kind, text] of [
  ["code", "收到，DEV 已部署，正式环境没动。"],
  ["code", "DEV 已更新到 aaaaaaa，流水线 1290032。"],
  ["research", "STAGING 是预发环境。"],
] as const) test(`R17/R34 有效通知批准后只核销一次：${text}`, async () => {
  const { core, progress, draft } = await delivered(kind);
  await draft(text);
  expect(core.gate.approve(1)).toBe(true);
  await b.settle();
  core.tick();
  expect(progress()).toBe("notified");
  expect(b.world.effects()).toHaveLength(1);
});
