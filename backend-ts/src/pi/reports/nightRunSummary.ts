import type { IssueStateDiagnostic } from "../issues/issueStateManager.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

type NightRunIssueSummary = Record<string, unknown> & {
  error?: string; evidence_links?: Record<string, string>; id: number; status: string; title: string;
};

type NightRunIssueCategories = {
  blocked: NightRunIssueSummary[];
  completed: NightRunIssueSummary[];
  failed: NightRunIssueSummary[];
  needs_user: NightRunIssueSummary[];
};

type NightRunSummaryInput = {
  allIssues: Array<Record<string, unknown>>;
  completedIssues: Array<Record<string, unknown>>;
  delegationID: string;
  diagnostics: IssueStateDiagnostic[];
  failedIssues: Array<Record<string, unknown>>;
  heartbeatIDs: string[];
  needsUserIssueIDs?: number[];
  projectLabel: string;
  source: string;
  window: { since: string; until: string };
};

export function buildNightRunSummary(input: NightRunSummaryInput): {
  issue_categories: NightRunIssueCategories;
  summary_text_zh: string;
} {
  const issue_categories = categorizeIssues(input);
  return { issue_categories, summary_text_zh: chineseSummary(input, issue_categories) };
}

function categorizeIssues(input: NightRunSummaryInput): NightRunIssueCategories {
  const all = input.allIssues.map(toIssueSummary).filter(isIssueSummary);
  const completed = input.completedIssues.map(toIssueSummary).filter(isIssueSummary);
  const failed = input.failedIssues.map(toIssueSummary).filter(isIssueSummary);
  const severities = severitiesByIssue(input.diagnostics);
  const needsUserIssueIDs = new Set(input.needsUserIssueIDs ?? []);
  for (const [issueID, issueSeverities] of severities) {
    if (issueSeverities.has("needs_user")) needsUserIssueIDs.add(issueID);
  }
  return {
    blocked: all.filter((issue) => severities.get(issue.id)?.has("blocked") && !needsUserIssueIDs.has(issue.id)),
    completed,
    failed,
    needs_user: all.filter((issue) => needsUserIssueIDs.has(issue.id))
  };
}

function chineseSummary(input: NightRunSummaryInput, categories: NightRunIssueCategories): string {
  const total = input.allIssues.length;
  const lines = [
    bt("b.pi.reports.nightRunSummary.2", { value: input.projectLabel || bt("b.pi.reports.nightRunSummary.1"), since: input.window.since, until: input.window.until }),
    bt("b.pi.reports.nightRunSummary.4", { value: input.source || "manual", value2: input.delegationID || bt("b.pi.reports.nightRunSummary.3"), value3: input.heartbeatIDs.join(", ") || bt("b.pi.reports.nightRunSummary.3") })
  ];
  if (total === 0) return [...lines, bt("b.pi.reports.nightRunSummary.5")].join("\n");
  lines.push(bt("b.pi.reports.nightRunSummary.6", { total, completedLength: categories.completed.length, failedLength: categories.failed.length, needs_userLength: categories.needs_user.length, blockedLength: categories.blocked.length }));
  lines.push(...categoryLines(bt("b.pi.reports.nightRunSummary.7"), categories.completed, false));
  lines.push(...categoryLines(bt("b.pi.reports.nightRunSummary.8"), categories.failed, true));
  lines.push(...categoryLines(bt("b.pi.reports.nightRunSummary.9"), categories.needs_user, true));
  lines.push(...categoryLines(bt("b.pi.reports.nightRunSummary.10"), categories.blocked, true));
  return lines.join("\n");
}

function categoryLines(label: string, issues: NightRunIssueSummary[], includeReason: boolean): string[] {
  if (issues.length === 0) return [bt("b.pi.reports.nightRunSummary.11", { label })];
  return [bt("b.pi.reports.nightRunSummary.12", { label })].concat(issues.map((issue) => `- ${issueLine(issue, includeReason)}`));
}

function issueLine(issue: NightRunIssueSummary, includeReason: boolean): string {
  const title = cleanString(issue.title) || `Issue ${issue.id}`;
  const reason = includeReason && cleanString(issue.error) ? bt("b.pi.reports.nightRunSummary.13", { cleanString: cleanString(issue.error) }) : "";
  return bt("b.pi.reports.nightRunSummary.14", { id: issue.id, title, reason, linksText: linksText(issue.evidence_links) });
}

function linksText(links: Record<string, string> | undefined): string {
  const entries = Object.entries(links ?? {}).filter(([, value]) => cleanString(value) !== "");
  if (entries.length === 0) return bt("b.pi.reports.nightRunSummary.3");
  return entries.map(([key, value]) => `${key}=${value}`).join(bt("b.pi.reports.nightRunSummary.15"));
}

function severitiesByIssue(diagnostics: IssueStateDiagnostic[]): Map<number, Set<IssueStateDiagnostic["severity"]>> {
  const map = new Map<number, Set<IssueStateDiagnostic["severity"]>>();
  for (const item of diagnostics) {
    const severities = map.get(item.issue_id) ?? new Set<IssueStateDiagnostic["severity"]>();
    severities.add(item.severity);
    map.set(item.issue_id, severities);
  }
  return map;
}

function toIssueSummary(value: Record<string, unknown>): NightRunIssueSummary | undefined {
  const id = typeof value.id === "number" && Number.isSafeInteger(value.id) ? value.id : 0;
  if (id <= 0) return undefined;
  return {
    ...value,
    error: cleanString(value.error),
    evidence_links: recordOfStrings(value.evidence_links),
    id,
    status: cleanString(value.status),
    title: cleanString(value.title)
  };
}

function isIssueSummary(value: NightRunIssueSummary | undefined): value is NightRunIssueSummary {
  return value !== undefined;
}

function recordOfStrings(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cleanString(entry)]));
}
