import { expect, test } from "bun:test";
import { autonomyFixture } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { createOwnSessionLinkItem, readOwnSessionLink } from "../ownSessions/ownSessionLinkItem.ts";
import { upsertInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { createContextBundle } from "../../db/repositories/contextBundles.ts";
import { createIntakeRun } from "../../db/repositories/intakeRuns.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { createPiCardDecideTools } from "./cardDecideTool.ts";

const setup = autonomyFixture("xuanwu-card-decide-");

test("card_decide 可在对话中直接关闭 own-session-link（例如用户说已经做完了）并广播刷新", async () => {
  const f = await setup();
  const now = new Date("2026-12-09T10:00:00.000Z");
  const chat = upsertInboxChat(f.db, { source: "dingtalk", chat_key: "dm-lin", chat_type: "direct", label: "琳" });
  const bundle = createContextBundle(f.db, { source: "dingtalk", title: "琳", summary: "提审", raw_text: "提审", event_refs: [1], normalized_items: [], metadata: {} }, now);
  const intakeRun = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "inbox-triage", source: "dingtalk", status: "completed" }, now);
  const linkId = createOwnSessionLinkItem(f.db, {
    bundleId: bundle.id,
    intakeRunId: intakeRun.id,
    runId: 1,
    index: 0,
    chat,
    decision: {
      conclusion: "triage_issue",
      reason: "安卓提审",
      confidence: 0.9,
      risk: "low",
      event_ids: [],
      issue: { title: "提交安卓审核", body: "提审" },
      related_session: { session_key: "codex:s1", done: false, note: "会话归档修复已验收" }
    } as never,
    project: null,
    skill: null,
    evidence: ["ev:1"],
    now
  });
  const cardId = `own-session-link:${linkId}`;
  const events: string[] = [];
  const tool = createPiCardDecideTools(f.db, {
    source: "runner_chat",
    bus: { publish: (ev: { type: string }) => events.push(ev.type) } as never
  })[0]!;

  const res = await tool.execute("t1", { card_id: cardId, decision: "approve", choice_id: "done" } as never, undefined, undefined, {} as never);
  expect((res.details as { ok: boolean }).ok).toBe(true);
  expect(readOwnSessionLink(f.db, linkId)?.status).toBe("ignored");
  expect(events).toContain("app.feed_changed");
  expect(projectAppFeed(f.db).page.items.some((it) => it.type === "card" && it.card.id === cardId)).toBe(false);
});

test("card_decide 在分拣会话中不可用，不存在的卡片返回明确错误", async () => {
  const f = await setup();
  expect(createPiCardDecideTools(f.db, { source: "inbox_triage_review" })).toEqual([]);
  const tool = createPiCardDecideTools(f.db, { source: "runner_chat" })[0]!;
  const res = await tool.execute("t2", { card_id: "own-session-link:9999", decision: "approve", choice_id: "done" } as never, undefined, undefined, {} as never);
  expect((res.details as { ok: boolean; message: string }).ok).toBe(false);
});

test("card_decide 在后台会话（如巡检）里拒绝执行，卡片保持待定", async () => {
  const f = await setup();
  for (const source of ["pi_manager_cycle", "supervisor", undefined]) {
    const tool = createPiCardDecideTools(f.db, { source })[0]!;
    const res = await tool.execute("t-bg", { card_id: "own-session-link:1", decision: "approve", choice_id: "done" } as never, undefined, undefined, {} as never);
    expect((res.details as { ok: boolean }).ok).toBe(false);
  }
});

test("card_decide 收到对 own-session-link 的 reject 时自动映射为 ignore/done 关闭卡片", async () => {
  const f = await setup();
  const now = new Date("2026-12-10T02:45:00.000Z");
  const chat = upsertInboxChat(f.db, { source: "dingtalk", chat_key: "dm-zhanghao", chat_type: "direct", label: "Aimee 张皓" });
  const bundle = createContextBundle(f.db, { source: "dingtalk", title: "张皓", summary: "原型讨论", raw_text: "原型讨论", event_refs: [1], normalized_items: [], metadata: {} }, now);
  const intakeRun = createIntakeRun(f.db, { bundle_id: bundle.id, skill_id: "inbox-triage", source: "dingtalk", status: "completed" }, now);
  const linkId = createOwnSessionLinkItem(f.db, {
    bundleId: bundle.id,
    intakeRunId: intakeRun.id,
    runId: 1,
    index: 0,
    chat,
    decision: {
      conclusion: "triage_issue",
      reason: "张皓发来新版原型",
      confidence: 0.95,
      risk: "low",
      event_ids: [],
      issue: { title: "开发无人制片厂创建任务表单并梳理新手引导", body: "原型讨论" },
      related_session: { session_key: "codex:s2", done: false, note: "原型性能已评估" }
    } as never,
    project: null,
    skill: null,
    evidence: ["ev:1"],
    now
  });
  const cardId = `own-session-link:${linkId}`;
  const tool = createPiCardDecideTools(f.db, { source: "runner_chat" })[0]!;
  const res = await tool.execute("t3", { card_id: cardId, decision: "reject", reason: "ignore" } as never, undefined, undefined, {} as never);
  expect(res.details).toMatchObject({ ok: true, card_id: cardId, decision: "approve", choice_id: "ignore" });
  expect(readOwnSessionLink(f.db, linkId)?.status).toBe("ignored");
});
