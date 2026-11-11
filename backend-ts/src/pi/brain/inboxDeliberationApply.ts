/**
 * R5.3：按审议结果改分拣计划里的一条结论。纯函数，不调模型；查项目、查 issue 由调用方传入。
 *
 * - keep / failed：原样。
 * - revise：只替换工程任务的 title / body / project_id / project_confidence 和回复草稿的 draft；
 *   event_ids、refs、purpose、回复目标一律不动。草稿不超过 TRIAGE_DRAFT_MAX_CHARS 并脱敏；项目不存在时保留原值。
 * - drop / already_tracked：改成 ignore，reason 写明是玄武拦下的。already_tracked 的引用必须是存在的 issue，否则按 keep。
 * - 风险只升不降：改后的文本命中敏感词则 high，原来 high 的保持 high。
 */
import type { PlannedDecision } from "../inbox/triageApply.ts";
import { isSensitiveText, TRIAGE_DRAFT_MAX_CHARS } from "../inbox/triageApply.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import type { InboxVerdict } from "./inboxDeliberation.ts";

export type DeliberationLookups = { projectExists: (id: string) => boolean; issueExists: (id: number) => boolean };
export type DeliberationOutcome = { decision: PlannedDecision; changed: boolean; note: string };

const TEXT_MAX = 12000;

export function applyDeliberation(planned: PlannedDecision, verdict: InboxVerdict, lookups: DeliberationLookups): DeliberationOutcome {
  const same = (note: string): DeliberationOutcome => ({ decision: planned, changed: false, note });
  if (verdict.failed) return same(`brain_review_failed: ${verdict.reason}`);
  if (verdict.verdict === "keep") return same("brain_review_keep");
  const reason = Array.from(cleanString(verdict.reason)).slice(0, 100).join("");
  if (verdict.verdict === "drop") {
    return { decision: { ...planned, conclusion: "ignore", reason: `brain_drop: ${reason}` }, changed: true, note: `brain_review_drop: ${reason}` };
  }
  if (verdict.verdict === "already_tracked") {
    const ref = cleanString(verdict.existing_ref);
    const match = /^issue:(\d+)$/.exec(ref);
    if (!match || !lookups.issueExists(Number(match[1]))) return same(`brain_review_already_tracked_ignored: invalid ref ${ref.slice(0, 40)}`);
    return { decision: { ...planned, conclusion: "ignore", reason: `brain_already_tracked: ${ref}` }, changed: true, note: `brain_review_already_tracked: ${ref}` };
  }
  return revise(planned, verdict, lookups);
}

function revise(planned: PlannedDecision, verdict: InboxVerdict, lookups: DeliberationLookups): DeliberationOutcome {
  const next: PlannedDecision = { ...planned };
  const changed: string[] = [];
  if (planned.conclusion === "reply_draft" && typeof verdict.draft === "string" && cleanString(verdict.draft)) {
    next.draft = redactSensitiveText(cleanString(verdict.draft)).slice(0, TRIAGE_DRAFT_MAX_CHARS);
    changed.push("draft");
  }
  if (planned.conclusion === "triage_issue" && planned.issue && verdict.issue) {
    const issue = { ...planned.issue };
    const title = cleanString(verdict.issue.title);
    const body = cleanString(verdict.issue.body);
    const project = cleanString(verdict.issue.project_id);
    if (title) { issue.title = redactSensitiveText(title).slice(0, TEXT_MAX); changed.push("title"); }
    if (body) { issue.body = redactSensitiveText(body).slice(0, TEXT_MAX); changed.push("body"); }
    if (project && lookups.projectExists(project)) {
      issue.project_id = project;
      const confidence = verdict.issue.project_confidence;
      if (typeof confidence === "number" && Number.isFinite(confidence)) issue.project_confidence = Math.min(1, Math.max(0, confidence));
      changed.push("project_id");
    }
    next.issue = issue;
  }
  if (changed.length === 0) return { decision: planned, changed: false, note: "brain_review_revise_without_changes" };
  if (planned.risk === "high" || isSensitiveText(next.draft, next.issue?.title, next.issue?.body)) next.risk = "high";
  return { decision: next, changed: true, note: `brain_review_revise: ${changed.join(",")}` };
}
