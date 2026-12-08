/**
 * 分拣评测的判分（ADR-XW-0103 第 10 节）。正确答案是用户后来实际做的事，不是玄武当时的结论。
 * 先看方向（动手 / 回复 / 不用管）对不对，再看要做的事里有没有该有的、有没有不该有的。
 */
import { parseTriageOutput } from "../inbox/triageSchema.ts";

export type TriageOutcomeKind = "act" | "reply" | "none";
export type TriageEvalCase = {
  id: string;
  run_id: number;
  /** 这件事对应的消息；同一段里别的事不参与判分 */
  event_ids: number[];
  /** 可以接受的方向，第一个是最好的 */
  kinds: TriageOutcomeKind[];
  /** 动手时，任务标题（或技能 id）里必须 / 不能出现的说法（正则，不分大小写） */
  must?: string[];
  must_not?: string[];
  /** 反例：不该动手的消息 */
  negative?: boolean;
  why: string;
  /** 用户过目过 */
  reviewed?: boolean;
};

export type TriageEvalVerdict = { ok: boolean; kind: TriageOutcomeKind | "invalid"; false_act: boolean; problem: string; summary: string };

const KIND: Record<string, TriageOutcomeKind> = {
  triage_issue: "act", direct_task: "act", run_skill: "act", todo: "act", reminder: "act", reply_draft: "reply", ignore: "none", remember: "none"
};
const RANK: Record<TriageOutcomeKind, number> = { act: 2, reply: 1, none: 0 };

export function scoreTriageOutput(item: TriageEvalCase, raw: unknown): TriageEvalVerdict {
  const parsed = parseTriageOutput(raw);
  if (!parsed.ok) return { ok: false, kind: "invalid", false_act: false, problem: parsed.error, summary: "" };
  const refs = new Set(item.event_ids.map((id) => `e${id}`));
  const decisions = parsed.output.decisions.filter((decision) => decision.event_refs.some((ref) => refs.has(ref)));
  if (decisions.length === 0) return { ok: false, kind: "invalid", false_act: false, problem: "没有覆盖这些消息", summary: "" };
  const kind = decisions.map((decision) => KIND[decision.conclusion] ?? "none").sort((a, b) => RANK[b] - RANK[a])[0]!;
  const acts = decisions.filter((decision) => KIND[decision.conclusion] === kind);
  // 只看这件事叫什么：正文里写「不据此合并或部署」也会出现「部署」，不能算对。
  const text = acts.map((decision) => [decision.issue?.title, decision.todo?.title, decision.reminder?.text, decision.skill?.id, decision.conclusion === "direct_task" ? decision.purpose : ""].filter(Boolean).join(" ")).join("\n");
  const summary = acts.map((decision) => `${decision.conclusion}: ${decision.purpose ?? decision.reason}`).join(" / ").slice(0, 200);
  const falseAct = kind === "act" && !item.kinds.includes("act");
  const result = (problem: string): TriageEvalVerdict => ({ ok: problem === "", kind, false_act: falseAct, problem, summary });
  if (!item.kinds.includes(kind)) return result(`应为 ${item.kinds.join(" / ")}，判成 ${kind}`);
  if (kind !== "act") return result("");
  const missing = (item.must ?? []).find((pattern) => !new RegExp(pattern, "i").test(text));
  if (missing) return result(`任务不是：${missing}`);
  const extra = (item.must_not ?? []).find((pattern) => new RegExp(pattern, "i").test(text));
  return result(extra ? `任务不该是：${extra}` : "");
}

export type TriageEvalRow = { case_id: string; negative: boolean; attempt: number; raw?: string; verdict: TriageEvalVerdict };

export function summarizeTriageEval(rows: TriageEvalRow[]) {
  const byCase = new Map<string, TriageEvalRow[]>();
  for (const row of rows) byCase.set(row.case_id, [...(byCase.get(row.case_id) ?? []), row]);
  const groups = [...byCase.values()];
  const negatives = rows.filter((row) => row.negative);
  const same = groups.filter((group) => group.every((row) => row.verdict.ok === group[0]!.verdict.ok && row.verdict.kind === group[0]!.verdict.kind));
  return {
    cases: groups.length, runs: rows.length,
    correct: ratio(rows.filter((row) => row.verdict.ok).length, rows.length),
    false_act: ratio(negatives.filter((row) => row.verdict.false_act).length, negatives.length),
    stable: ratio(same.length, groups.length),
    invalid: rows.filter((row) => row.verdict.kind === "invalid").length
  };
}

function ratio(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round(part / whole * 1000) / 1000;
}
