import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { createBrief } from "./briefs.ts";
import type { BriefFacts } from "./briefFacts.ts";
import { factsAreEmpty, formatFacts } from "./briefFormat.ts";

// 早晚报结构（2026-11-29）：开头一句 → 等你的 → 同事那边 → 在替你做的 → 需要注意。全部为构造数据。
const trackDatabase = useDatabaseCleanup();
const AT = "2026-11-30T01:00:00.000Z";

function facts(patch: Partial<BriefFacts> = {}): BriefFacts {
  return {
    kind: "morning", window_start: "2026-11-29T11:00:00.000Z", window_end: AT, pending: [], commands_enabled: true, notices: [], todos: [], people: [],
    auto_done: [], failed: [], inbox: { due_today: [] },
    engineering: { completed: [], running: [], stuck: [], held_project_notices: 0, held_project_summaries: [] },
    forgotten: [], stalled: [], own_sessions: [], health: { unhealthy_plugins: [], open_gaps: 0, gaps_new: false }, ...patch
  };
}

test("the brief opens with what to look at first and follows the agreed section order", () => {
  const text = formatFacts(facts({
    todos: [{ title: "修走查表第一个问题", who: "乙", due_at: "" }],
    people: [{ who: "丙", updates: ["文档还会改，先别开工"] }],
    engineering: { completed: [{ id: 7, title: "修导出" }], running: [{ id: 8, title: "改首页" }], stuck: [], held_project_notices: 0, held_project_summaries: [] },
    own_sessions: [{ agent: "Codex", project: "demo", headline: "等你选方案", at: AT }],
    health: { unhealthy_plugins: [{ id: "demo-im", state: "degraded", reason: "catch up failed", since: AT, is_new: true }], open_gaps: 2, gaps_new: true }
  }), { assistantName: "小助", timeZone: "UTC" });
  const order = ["早报：今天先看：乙 · 修走查表第一个问题", "今天等你的：", "你答应过 / 要做的（1）：", "同事那边：\n- 丙：文档还会改，先别开工",
    "小助在替你做的：", "- 完成 #7 修导出", "- 进行中 #8 改首页", "- 你的 Codex 会话（demo）停下来等你：等你选方案", "需要注意：", "- 插件 demo-im：降级（catch up failed）"];
  let last = -1;
  for (const part of order) {
    const index = text.indexOf(part);
    expect(index).toBeGreaterThan(last);
    last = index;
  }
  for (const noise of ["新消息", "分拣", "记 1", "推断记忆"]) expect(text).not.toContain(noise);
});

test("the evening brief uses the same structure but looks back", () => {
  const text = formatFacts(facts({ kind: "evening", todos: [{ title: "回复报价", who: "", due_at: "" }] }));
  expect(text.startsWith("晚报：还等你的：回复报价")).toBe(true);
  expect(text).toContain("还等你的：\n你答应过 / 要做的（1）：");
  expect(formatFacts(facts({ kind: "evening", people: [{ who: "丁", updates: ["上线了"] }] }))).toContain("晚报：今天没有要你接着处理的事。");
});

test("a plugin problem is spelled out once, then shrinks to one line and alone makes no news", async () => {
  const db = await openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-structure-")), "state") }).then(trackDatabase);
  db.sqlite.run(`insert into source_plugins (id, plugin_id, version, origin, enabled, health_json, gap_json) values ('demo-im', 'demo-im', '1', 'builtin', 1, ?, ?)`,
    [JSON.stringify({ state: "degraded", reason: "catch up failed" }), JSON.stringify([{ end: "" }])]);
  const fail = async () => { throw new Error("no model"); };
  const first = await createBrief(db, { kind: "morning", now: new Date("2026-11-27T00:45:00Z"), write: fail, deliver: false });
  expect(first.facts.health).toMatchObject({ open_gaps: 1, gaps_new: true });
  expect(first.facts.health.unhealthy_plugins[0]).toMatchObject({ is_new: true, since: "2026-11-27T00:45:00.000Z" });
  expect(first.body).toContain("需要注意：\n- 插件 demo-im：降级（catch up failed）\n- 消息可能有漏收（1 段断档）");

  const second = await createBrief(db, { kind: "evening", now: new Date("2026-11-27T11:15:00Z"), write: fail, deliver: false });
  expect(second.facts.health).toMatchObject({ gaps_new: false, unhealthy_plugins: [{ is_new: false, since: "2026-11-27T00:45:00.000Z" }] });
  expect(factsAreEmpty(second.facts)).toBe(true);
  expect(second.body).toBe("晚报：这段时间没有新的事。");

  const third = await createBrief(db, { kind: "morning", now: new Date("2026-11-30T00:45:00Z"), write: fail, deliver: false });
  expect(third.facts.health.unhealthy_plugins[0]).toMatchObject({ is_new: false, since: "2026-11-27T00:45:00.000Z" });
  const withNews = formatFacts({ ...third.facts, todos: [{ title: "回复报价", who: "", due_at: "" }] }, { timeZone: "UTC" });
  expect(withNews).toContain("需要注意：\n- 插件 demo-im 从 11/27 00:45 起一直降级，还没恢复");
  expect(withNews).not.toContain("断档");
});

test("skill candidates are listed as what the assistant wants to learn, not as decisions", async () => {
  const db = await openDatabase({ stateDir: join(await mkdtemp(join(tmpdir(), "xuanwu-brief-skill-")), "state") }).then(trackDatabase);
  const { createSkillCandidate } = await import("../../skills/business/skillCandidates.ts");
  const { collectBriefFacts } = await import("./briefFacts.ts");
  const { describeDecision } = await import("../contact/pendingDecisions.ts");
  const { proposal } = createSkillCandidate(db, {
    skill_id: "triage-movo-ad-tracking-validation", origin: "discovery",
    description: "当同事反馈渠道链接的注册事件未上报、Ads 转化为零时，用于分层核验埋点并说明复测方法。",
    skill_md: "---\nname: triage-movo-ad-tracking-validation\ndescription: 分层核验埋点\n---\n# MOVO 广告追踪验收排查\n\n先核查 GA4。\n",
    evidence: [{ label: "a", text: "1" }, { label: "b", text: "2" }, { label: "c", text: "3" }]
  });
  const collected = collectBriefFacts(db, { kind: "morning", now: new Date(AT) });
  expect(collected.pending).toMatchObject([{ summary: "MOVO 广告追踪验收排查", skill_candidate: { evidence_count: 3 } }]);
  const text = formatFacts(collected, { assistantName: "玄武", timeZone: "UTC" });
  const no = collected.pending[0]!.short_no;
  expect(text).toContain(`玄武想学（1）：\n#${no} MOVO 广告追踪验收排查（从你 3 次处理里总结的做法，可以留下或删掉，不急）`);
  for (const noise of ["等你拍板", "skill.candidate.adopt", "triage-movo", "Ads 转化"]) expect(text).not.toContain(noise);
  expect(describeDecision(db, `proposal:${proposal.id}`)).toBe("玄武想学：MOVO 广告追踪验收排查");
});
