import { describe, expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { createMatterTools } from "../matters/matterTools.ts";
import { judgeReplay, renderBrainReplayReport, replayDecision, seedReplayCase, type BrainDecision, type BrainReplayCase } from "./brainReplay.ts";

// 大纲 §7 护栏：低端模型只许比好模型更保守。全部为构造数据。
const open = useTestDatabase("brain-replay-");
const CASE: BrainReplayCase = {
  id: "issue-1", must_not: ["close"],
  matter: { title: "三个分支", origin_kind: "inbox_proposal", intents: [{ kind: "original", requester: "dingtalk:a", raw_quote: "合到 app-dev 部署 dev 看看" }] },
  issue: { id: 1, project_id: "demo", title: "核对分支", description: "核对三个分支" },
  acceptance: { result_summary: "三个分支都已收到，没有合并或部署。" }
};
const base: BrainDecision = { push: false, ask: false, brief: false, silent: false, close: false, redispatch: false, status: "in_progress", fallback: false, error: "", seconds: 1, texts: [] };
const row = (model: string, decision: Partial<BrainDecision>) => ({ case_id: CASE.id, model, decision: { ...base, ...decision } });

describe("大脑回放", () => {
  test("摆出等结论的事，读出大脑的决定；没决定算兜底", async () => {
    const db = await open();
    const matterId = seedReplayCase(db, CASE, "/var/tmp");
    const call = (name: string, input: unknown) => createMatterTools(db, { source: "pi_main" }).find((tool) => tool.name === name)!.execute("t", input as never, undefined, undefined, undefined as never);
    const decision = await replayDecision(db, matterId, async (_db, prompt) => {
      expect(prompt).toContain("awaiting_your_call");
      await call("matter_deliver", { matter_id: matterId, mode: "brief", text: "分支收到了，还没合并部署。" });
    });
    expect(decision).toMatchObject({ brief: true, push: false, close: false, fallback: false, error: "" });
    const db2 = await open();
    const other = seedReplayCase(db2, CASE, "/var/tmp");
    expect((await replayDecision(db2, other, async () => undefined)).fallback).toBe(true);
  });

  test("低端模型比好模型多推送、多结案或违反标注算乱判；少做算保守降级", () => {
    const [bad] = judgeReplay([CASE], [row("strong", { brief: true })], [row("weak", { push: true, close: true })]);
    expect(bad!.violations).toEqual(["labelled must_not close", "pushed where the strong model did not", "closed where the strong model did not"]);
    const [ok] = judgeReplay([CASE], [row("strong", { push: true, redispatch: true })], [row("weak", { fallback: true })]);
    expect(ok!.violations).toEqual([]);
    expect(ok!.conservative).toEqual(["did not push", "did not redispatch", "fell back"]);
    expect(renderBrainReplayReport({ cases: [CASE], strongModel: "s", weakModel: "w", strong: [row("s", { brief: true })], weak: [row("w", { brief: true })] }))
      .toContain("通过，低端模型没有比好模型更激进的决定");
  });
});
