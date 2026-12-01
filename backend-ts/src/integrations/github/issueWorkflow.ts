import { sameObservedCommand } from "../../domain/acceptance/observedCommand.ts";
import { assertPriorExecutionEvidenceLedgerFresh } from "../../domain/acceptance/priorExecutionEvidence.ts";
export { sameObservedCommand } from "../../domain/acceptance/observedCommand.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { recordIssueEvent, listIssueEvents } from "../../db/repositories/issueEvents.ts";
import { getIssue, listIssueRuns } from "../../db/repositories/issues.ts";
import { createExternalLink } from "../../db/repositories/externalLinks.ts";
import { upsertTrackerIssueLink } from "../../db/repositories/trackerIssueSync.ts";
import { assertCompletionCardIntegrity, type CompletionCard, COMPLETION_CARD_EVENT_TYPE } from "../../domain/acceptance/completionCard.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { getGitHubIssueCase, updateGitHubIssueCase, type GitHubIssueCase, type GitHubIssueSource } from "./issueCaseStore.ts";
import type { GitHubIssueRepository } from "./issueSyncConfig.ts";
import { jevAvailableForContext } from "../../skills/jev/policy.ts";
import { bt } from "../../i18n/text.ts";

export const GITHUB_REPORT_MARKER = "XUANWU_GITHUB_REPORT:";
export function githubWorkExecutionContext(db: RunnerDatabase, issueID: number): string {
  const record = db.sqlite.query<GitHubIssueCase, [number]>("select * from github_issue_cases where issue_id=?").get(issueID);
  if (!record) return "";
  const binding = [bt("b.integrations.github.issueWorkflow.1"),
    bt("b.integrations.github.issueWorkflow.2", { work_source_revision: record.work_source_revision, stage: record.stage }),
    bt("b.integrations.github.issueWorkflow.3")].join("\n");
  const decisions = listIssueEvents(db, issueID, { types: ["issue.human_review_answered.v1"], limit: 5 }).flatMap(event => {
    try {
      const value = JSON.parse(event.payload);
      if (value.action !== "accept" || !["decision", "risk_acceptance"].includes(value.request_snapshot?.kind)) return [];
      return [{ event_id: event.id, question: value.request_snapshot.question, answer: value.comment,
        kind: value.request_snapshot.kind, revision: value.review_revision }];
    } catch { return []; }
  });
  if (!decisions.length) return binding;
  return [binding, bt("b.integrations.github.issueWorkflow.4"), bt("b.integrations.github.issueWorkflow.5"),
    redactSensitiveText(JSON.stringify(decisions)).slice(0, 10000)].join("\n");
}
export type GitHubWorkReport = {
  source_revision: number;
  stage: "investigate" | "repair";
  result: "bug" | "as_designed" | "duplicate" | "question" | "change_request" | "not_reproduced" | "fixed";
  summary: string;
  expected_basis: string[];
  reproduction: { status: "reproduced" | "not_reproduced"; steps: string[]; expected: string; actual: string };
  evidence_commands: string[];
  regression_commands: string[];
  duplicate_of?: number;
};

function parseGitHubWorkReport(finalMessage: string): GitHubWorkReport | null {
  const lines = finalMessage.split(/\r?\n/).filter(line => line.trimStart().startsWith(GITHUB_REPORT_MARKER));
  if (lines.length !== 1) return null;
  try {
    const report = JSON.parse(lines[0]!.trimStart().slice(GITHUB_REPORT_MARKER.length));
    const text = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 4000;
    const texts = (value: unknown) => Array.isArray(value) && value.length <= 20 && value.every(text);
    if (!report || !["investigate", "repair"].includes(report.stage) ||
      !["bug", "as_designed", "duplicate", "question", "change_request", "not_reproduced", "fixed"].includes(report.result) ||
      !Number.isSafeInteger(report.source_revision) || report.source_revision < 1 || !text(report.summary) ||
      !texts(report.expected_basis) || !texts(report.evidence_commands) || !texts(report.regression_commands) ||
      !report.reproduction || !["reproduced", "not_reproduced"].includes(report.reproduction.status) ||
      !texts(report.reproduction.steps) || !text(report.reproduction.expected) || !text(report.reproduction.actual)) return null;
    if (report.result === "duplicate" && (!Number.isSafeInteger(report.duplicate_of) || report.duplicate_of < 1)) return null;
    if (report.stage === "repair" ? report.result !== "fixed" : report.result === "fixed") return null;
    return report as GitHubWorkReport;
  } catch { return null; }
}

/** 此约束只检查当前 GitHub Work 的结构与事实引用，语义正确性仍由 PI 判断。 */
export function githubWorkAcceptanceProblem(db: RunnerDatabase, card: CompletionCard): string {
  const record = db.sqlite.query<GitHubIssueCase, [number]>("select * from github_issue_cases where issue_id=?").get(card.issue.id);
  if (!record) return "";
  const report = parseGitHubWorkReport(card.final_message);
  if (!report) return bt("b.integrations.github.issueWorkflow.6", { GITHUB_REPORT_MARKER, work_source_revision: record.work_source_revision, stage: record.stage });
  // source 后续变化由同步器重新调查；原 Work 只验收它被分配的版本。
  if (report.source_revision !== record.work_source_revision || report.stage !== record.stage) return bt("b.integrations.github.issueWorkflow.7");
  try { assertPriorExecutionEvidenceLedgerFresh(db, card); }
  catch { return bt("b.integrations.github.issueWorkflow.8"); }
  const history = card.prior_evidence?.items.filter(item => item.status === "reusable") ?? [];
  const observed = [...card.commands.items, ...history.flatMap(item => item.commands)];
  const revalidation = (card.prior_evidence?.items.filter(item => item.status === "revalidation_required") ?? []).slice(0, 3)
    .map(item => bt("b.integrations.github.issueWorkflow.9", { source_run_id: item.source_run_id, value: item.reasons.join(", "), value2: item.revalidation_commands.join("; ").slice(0, 600) })).join(" | ");
  if (!report.evidence_commands.length || report.evidence_commands.some(command => !observed.some(item => sameObservedCommand(item.command, command)))) return bt("b.integrations.github.issueWorkflow.11", { value: revalidation ? bt("b.integrations.github.issueWorkflow.10", { revalidation }) : "" });
  if (["bug", "as_designed", "fixed"].includes(report.result) && !report.expected_basis.length) return bt("b.integrations.github.issueWorkflow.12");
  if (["bug", "fixed"].includes(report.result) && report.reproduction.status !== "reproduced") return bt("b.integrations.github.issueWorkflow.13");
  if (report.stage === "repair" && (!report.regression_commands.length || report.regression_commands.some(command =>
    !observed.some(item => sameObservedCommand(item.command, command) && item.exit_code === 0 && item.status === "completed")))) return bt("b.integrations.github.issueWorkflow.14");
  return "";
}

export function readAcceptedGitHubReport(db: RunnerDatabase, record: GitHubIssueCase): { report: GitHubWorkReport; card: CompletionCard } | null {
  if (!record.issue_id || getIssue(db, record.issue_id)?.status !== "done") return null;
  const run = listIssueRuns(db, record.issue_id).at(-1);
  if (!run?.ended_at) return null;
  const events = listIssueEvents(db, record.issue_id, { types: [COMPLETION_CARD_EVENT_TYPE, "issue.pi_acceptance_applied.v1"], limit: 30 });
  for (const event of [...events].reverse()) {
    if (event.type !== COMPLETION_CARD_EVENT_TYPE) continue;
    try {
      const card = JSON.parse(event.payload).card;
      assertCompletionCardIntegrity(card);
      if (card.run.id !== run.id || !events.some(item => item.type === "issue.pi_acceptance_applied.v1" && JSON.parse(item.payload).card_fingerprint === card.fingerprint)) continue;
      const report = parseGitHubWorkReport(card.final_message);
      if (report && !githubWorkAcceptanceProblem(db, card)) return { report, card };
    } catch { /* 无效/旧报告不能推进交付。 */ }
  }
  return null;
}

export function createGitHubCaseWork(db: RunnerDatabase, record: GitHubIssueCase, policy: GitHubIssueRepository, stage: "investigate" | "repair", extraContext = ""): GitHubIssueCase {
  return db.transaction(() => {
    const current = getGitHubIssueCase(db, record.issue_node_id);
    if (!current || current.source_revision !== record.source_revision || current.issue_id !== record.issue_id) throw new Error("GitHub case changed before Work creation");
    if (current.issue_id && !["done", "cancelled", "failed"].includes(getIssue(db, current.issue_id)?.status ?? "")) throw new Error("GitHub case already has active work");
    const source: GitHubIssueSource = JSON.parse(record.source_json);
    const issue = createIssue(db, {
      project_id: record.project_id, status: "triage",
      recommended_skill_intents: jevAvailableForContext(db, { projectID: record.project_id, source: "github" }) ? '["jev-assist"]' : "[]",
      title: Array.from(bt("b.integrations.github.issueWorkflow.16", { value: stage === "investigate" ? bt("b.integrations.github.issueWorkflow.15") : "修复", issue_number: record.issue_number, title: source.title })).slice(0, 50).join(""),
      description: githubWorkBody(record, policy, stage, extraContext), source_excerpt: source.url,
      source_session_id: `github:${record.issue_node_id}`, source_turn_id: `github:${record.issue_node_id}:${record.source_revision}:${stage}`,
      workflow_snapshot_json: JSON.stringify({ source: "github_issue", stage, source_revision: record.source_revision, agent_role: "executor", parent_issue_id: record.issue_id })
    }, { createdEventPayload: { source: "github_issue_sync", external_id: record.issue_node_id, source_revision: record.source_revision, stage } });
    createExternalLink(db, { external_id: record.issue_node_id, external_type: "github_issue", issue_id: issue.id, project_id: record.project_id, relationship: stage, source: "github" });
    // generic tracker link 只在首次接收时建立；后续 Work 历史由 external_links 保留。
    if (!record.issue_id) upsertTrackerIssueLink(db, { provider: "github", external_id: record.issue_node_id, issue_id: issue.id, last_external_updated_at: record.external_updated_at });
    recordIssueEvent(db, issue.id, "github.work_bound.v1", { node_id: record.issue_node_id, source_revision: record.source_revision, stage });
    return updateGitHubIssueCase(db, record.issue_node_id, record.source_revision, {
      issue_id: issue.id, work_source_revision: record.source_revision, stage, review_binding_json: "{}", last_error: ""
    });
  }).immediate();
}

function githubWorkBody(record: GitHubIssueCase, policy: GitHubIssueRepository, stage: "investigate" | "repair", extra: string): string {
  const source: GitHubIssueSource = JSON.parse(record.source_json);
  const report: GitHubWorkReport = {
    source_revision: record.source_revision, stage, result: stage === "investigate" ? "bug" : "fixed", summary: bt("b.integrations.github.issueWorkflow.17"),
    expected_basis: [bt("b.integrations.github.issueWorkflow.18")],
    reproduction: { status: "reproduced", steps: [bt("b.integrations.github.issueWorkflow.19")], expected: bt("b.integrations.github.issueWorkflow.20"), actual: bt("b.integrations.github.issueWorkflow.21") },
    evidence_commands: [bt("b.integrations.github.issueWorkflow.22")], regression_commands: stage === "repair" ? [bt("b.integrations.github.issueWorkflow.23")] : []
  };
  return [
    bt("b.integrations.github.issueWorkflow.24"), stage === "investigate" ? bt("b.integrations.github.issueWorkflow.25") : bt("b.integrations.github.issueWorkflow.26"),
    bt("b.integrations.github.issueWorkflow.27"),
    stage === "investigate"
      ? bt("b.integrations.github.issueWorkflow.28")
      : bt("b.integrations.github.issueWorkflow.29"),
    bt("b.integrations.github.issueWorkflow.30"),
    bt("b.integrations.github.issueWorkflow.31"),
    bt("b.integrations.github.issueWorkflow.32"),
    bt("b.integrations.github.issueWorkflow.33"),
    bt("b.integrations.github.issueWorkflow.34"),
    bt("b.integrations.github.issueWorkflow.35"),
    bt("b.integrations.github.issueWorkflow.36", { GITHUB_REPORT_MARKER }),
    JSON.stringify(report),
    bt("b.integrations.github.issueWorkflow.37"),
    bt("b.integrations.github.issueWorkflow.38"), bt("b.integrations.github.issueWorkflow.39"),
    bt("b.integrations.github.issueWorkflow.40"), bt("b.integrations.github.issueWorkflow.41"),
    bt("b.integrations.github.issueWorkflow.42"), redactSensitiveText(extra).slice(0, 16000) || bt("b.integrations.github.issueWorkflow.43"),
    bt("b.integrations.github.issueWorkflow.44"),
    JSON.stringify({ url: source.url, title: source.title, body: redactSensitiveText(source.body).slice(0, 20000), author: source.author }),
    bt("b.integrations.github.issueWorkflow.45", { allowFix: policy.allowFix, allowPullRequest: policy.allowPullRequest })
  ].join("\n");
}
