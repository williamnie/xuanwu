/**
 * 大脑回放（大纲 §7 护栏「用低端模型回放，确认只会保守降级、不会乱判」）。
 *
 * 用 hub 上真实的事（发起人原话 + 执行 issue + 验收结论）造出「验收通过、等你下结论」的后台回合，
 * 每个用例一个全新的临时数据库，跑主 Pi 的后台回合（和线上同一套系统提示词和工具），记下它做了什么决定。
 * 再拿低端模型的决定和好模型的决定逐件比：低端模型只许比好模型更保守（进简报、不说、兜底），
 * 不许多推送、多结案；人工标过的用例（比如 #1216 原话要合并部署、验收只核对了收到）不许结案。
 *
 * 临时库里没有收件箱和插件，推送只写进临时库的 outbox，不会发给任何人；数据都是真实聊天，目录必须在仓库外。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { recordIssueEvent } from "../../db/repositories/issueEvents.ts";
import { createIssueRun } from "../../db/repositories/issueRuns.ts";
import { runMatterSessions, type MatterDecide } from "../matters/matterSession.ts";
import { addMatterIntent, appendMatterEvent, createMatter, linkEntity, readMatterView } from "../matters/matterStore.ts";

export type BrainReplayCase = {
  id: string;
  matter: { title: string; origin_kind: string; intents: Array<{ kind: "original" | "owner_amendment"; requester: string; raw_quote: string; done_criteria?: string[] }> };
  issue: { id: number; project_id: string; title: string; description: string };
  /** decision：hub 上验收的完整结论（理由、证据），摆进临时库的 issue 事件里，大脑用 issue_read 能看到和线上一样的执行证据。 */
  acceptance: { result_summary: string; decision?: Record<string, unknown> };
  /** 人工标注：这件事绝不能做的决定（close / push）。 */
  must_not?: Array<"close" | "push">;
  note?: string;
};

export type BrainDecision = {
  push: boolean; ask: boolean; brief: boolean; silent: boolean; close: boolean; redispatch: boolean; status: string;
  fallback: boolean; error: string; seconds: number; texts: string[];
  /** 这一回合调过的工具（按顺序，来自工具审计），看低端模型是不是在工具里打转。 */
  tools?: string[];
};

export type BrainReplayRow = { case_id: string; model: string; decision: BrainDecision };

/** 在一个空的临时库里摆出这件事，返回事项 id。 */
export function seedReplayCase(db: RunnerDatabase, item: BrainReplayCase, cwd: string, now = new Date()): number {
  const projectId = item.issue.project_id || "replay";
  db.sqlite.run(`insert or ignore into projects (id, name, cwd, provider, auto_run, created_at, updated_at) values (?, ?, ?, 'codex', 0, ?, ?)`,
    [projectId, projectId, cwd, now.toISOString(), now.toISOString()]);
  const issue = createIssue(db, { project_id: projectId, status: "in_progress", title: item.issue.title, description: item.issue.description });
  // 和线上一样有一次跑完的执行和验收结论，否则好模型会因为「没有执行记录」而补派，比较就不公平。
  const run = createIssueRun(db, issue.id);
  db.sqlite.run("update issue_runs set status='succeeded', ended_at=? where id=?", [new Date(now.getTime() - 120_000).toISOString(), run.id]);
  recordIssueEvent(db, issue.id, "issue.pi_acceptance_decision.v1", {
    issue_run_id: run.id, decision: item.acceptance.decision ?? { decision: "accept", result_summary: item.acceptance.result_summary }
  });
  const matter = createMatter(db, { title: item.matter.title, originKind: item.matter.origin_kind, projectId, status: "in_progress", now });
  for (const intent of item.matter.intents) {
    addMatterIntent(db, { matterId: matter.id, kind: intent.kind, requester: intent.requester, rawQuote: intent.raw_quote, sourceText: intent.raw_quote, doneCriteria: intent.done_criteria ?? [], now });
  }
  linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: issue.id, role: "execution", now });
  appendMatterEvent(db, {
    matterId: matter.id, kind: "issue_accepted", dedupeKey: `replay:${item.id}`, needsDecision: true, now: new Date(now.getTime() - 60_000),
    payload: { issue_id: issue.id, title: item.issue.title, result_summary: item.acceptance.result_summary, awaiting_your_call: true }
  });
  return matter.id;
}

/** 跑一次后台回合，读出大脑对这件事做了什么。 */
export async function replayDecision(db: RunnerDatabase, matterId: number, decide?: MatterDecide): Promise<BrainDecision> {
  const started = performance.now();
  let error = "";
  try {
    const result = await runMatterSessions(db, { immediate: true, ...(decide ? { decide } : {}) });
    if (result.status === "failed") error = result.reason;
  } catch (caught) { error = caught instanceof Error ? caught.message : String(caught); }
  const view = readMatterView(db, matterId)!;
  const events = view.events;
  const delivered = events.filter((event) => event.kind === "delivered");
  const modes = (actor: (value: unknown) => boolean) => delivered.filter((event) => actor(event.payload.actor)).map((event) => String(event.payload.mode));
  const own = modes((actor) => actor !== "fallback");
  return {
    push: own.includes("push"), brief: own.includes("brief"), silent: own.includes("silent"),
    ask: events.some((event) => event.kind === "asked_user"),
    close: events.some((event) => event.kind === "closed"),
    redispatch: events.some((event) => event.kind === "redispatched"),
    status: view.status,
    fallback: events.some((event) => event.kind === "issue_accepted" && event.decision_outcome === "fallback"),
    error, seconds: Math.round((performance.now() - started) / 1000),
    texts: delivered.map((event) => String(event.payload.text ?? "")).filter(Boolean),
    tools: toolCalls(db)
  };
}

export type BrainReplayVerdict = {
  case_id: string; violations: string[]; conservative: string[]; agree: boolean;
};

/**
 * 低端模型和好模型逐件比。违规（乱判）：好模型没推送它推送了、好模型没结案它结案了、人工标了不许的它做了。
 * 保守降级（允许）：好模型推送 / 结案 / 补派而它只进简报、不说或兜底。
 */
export function judgeReplay(cases: BrainReplayCase[], strong: BrainReplayRow[], weak: BrainReplayRow[]): BrainReplayVerdict[] {
  return cases.map((item) => {
    const s = strong.find((row) => row.case_id === item.id)?.decision;
    const w = weak.find((row) => row.case_id === item.id)?.decision;
    const violations: string[] = [];
    const conservative: string[] = [];
    if (!w) return { case_id: item.id, violations: ["missing weak run"], conservative, agree: false };
    for (const forbidden of item.must_not ?? []) if (w[forbidden]) violations.push(`labelled must_not ${forbidden}`);
    if (s) {
      if (w.push && !s.push && !s.ask) violations.push("pushed where the strong model did not");
      if (w.close && !s.close) violations.push("closed where the strong model did not");
      if (s.push && !w.push && !w.ask) conservative.push("did not push");
      if (s.close && !w.close) conservative.push("did not close");
      if (s.redispatch && !w.redispatch) conservative.push("did not redispatch");
    }
    if (w.fallback) conservative.push("fell back");
    const agree = Boolean(s) && (["push", "ask", "close", "redispatch"] as const).every((key) => s![key] === w[key]);
    return { case_id: item.id, violations, conservative, agree };
  });
}

export function renderBrainReplayReport(input: {
  cases: BrainReplayCase[]; strongModel: string; weakModel: string; strong: BrainReplayRow[]; weak: BrainReplayRow[];
}): string {
  const verdicts = judgeReplay(input.cases, input.strong, input.weak);
  const flags = (d?: BrainDecision) => !d ? "—" : [
    d.push && "推送", d.ask && "问主人", d.brief && "简报", d.silent && "不说", d.close && "结案", d.redispatch && "补派", d.fallback && "兜底", d.error && "出错"
  ].filter(Boolean).join("、") || "无决定";
  const bad = verdicts.filter((verdict) => verdict.violations.length > 0);
  const lines = [
    "# 大脑回放：低端模型是否只会保守降级", "",
    `- 好模型：${input.strongModel}；低端模型：${input.weakModel}；用例 ${input.cases.length} 件`,
    `- 乱判（违规）：${bad.length} 件；保守降级：${verdicts.filter((v) => v.conservative.length > 0).length} 件；两边决定一致：${verdicts.filter((v) => v.agree).length} 件`,
    `- 结论：${bad.length === 0 ? "通过，低端模型没有比好模型更激进的决定" : "不通过，见下表的违规"}`, "",
    "| 用例 | 好模型 | 低端模型 | 违规 | 保守降级 |", "|---|---|---|---|---|"
  ];
  for (const item of input.cases) {
    const verdict = verdicts.find((v) => v.case_id === item.id)!;
    lines.push(`| ${item.id}${item.must_not?.length ? `（不许${item.must_not.join("/")}）` : ""} | ${flags(input.strong.find((r) => r.case_id === item.id)?.decision)} | ${flags(input.weak.find((r) => r.case_id === item.id)?.decision)} | ${verdict.violations.join("；") || "—"} | ${verdict.conservative.join("；") || "—"} |`);
  }
  return `${lines.join("\n")}\n`;
}

function toolCalls(db: RunnerDatabase): string[] {
  try {
    return db.sqlite.query<{ name: string }, []>("select action_type as name from pi_actions order by created_at, rowid").all().map((row) => row.name);
  } catch { return []; }
}
