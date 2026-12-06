/**
 * v0.4.0 M2.8（大纲 §4 收旧脑）：heartbeat 的项目信号改为喂给主 Pi 的 Matter 事件。
 *
 * 项目体检（pi/reports/projectFindings.ts）发现的问题以前只进简报和常驻指令，大脑看不到。
 * 现在每个调度周期把它们写成所在事项的 `project_signal` 待决事件，由大脑决定问主人、补派、进简报还是不说：
 * - issue 卡住（stale_issue）、反复出同类错（failure_pattern）、失败（pi_failed，验收已经报过 issue_failed 的不重复）：挂到 issue 的事项；
 * - 项目暂停（project_hold:*，比如工作区有未提交改动）：挂到这个项目暂停这件事上（每个项目每种原因一件）；
 * - 等主人（pi_needs_user）不再写：issue_needs_owner / owner_waiting 已经交给大脑。
 * 只看最近 3 天有变化的信号；同一个信号（同一 issue、原因、更新时间）只写一次。issue 本身的自愈（重试、重排）仍由执行层按固定规则做。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getIssue } from "../../db/repositories/issues.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { scanProjectFindings, type ProjectFinding } from "../reports/projectFindings.ts";
import { ensureIssueMatter } from "./matterLinking.ts";
import { appendMatterEvent, createMatter, linkEntity, matterForEntity } from "./matterStore.ts";

export const PROJECT_SIGNAL_EVENT = "project_signal";
const RECENT_MS = 3 * 24 * 60 * 60 * 1000;
const PROJECT_HOLD_ENTITY = "project_hold";

export function feedProjectSignals(db: RunnerDatabase, now = new Date()): { events: number } {
  let events = 0;
  for (const project of listProjects(db)) {
    let findings: ProjectFinding[];
    try { findings = scanProjectFindings(db, project.id, { now }); } catch { continue; }
    for (const finding of findings) {
      if (finding.reason === "pi_needs_user") continue;
      const changedAt = Date.parse(finding.updated_at);
      if (!Number.isFinite(changedAt) || now.getTime() - changedAt > RECENT_MS) continue;
      const matterId = finding.issue_id > 0 ? issueMatter(db, finding, now) : holdMatter(db, project.name || project.id, finding, now);
      if (matterId === null) continue;
      const key = finding.issue_id > 0 ? `issue:${finding.issue_id}` : `hold:${finding.project_id}`;
      const written = appendMatterEvent(db, {
        matterId, kind: PROJECT_SIGNAL_EVENT, needsDecision: true, now,
        dedupeKey: `signal:${key}:${finding.reason}:${finding.updated_at}`,
        payload: {
          issue_id: finding.issue_id, project_id: finding.project_id, title: finding.title, reason: finding.reason,
          category: finding.category, severity: finding.severity, status: finding.status, message: finding.message
        }
      });
      if (written.inserted) events += 1;
    }
  }
  return { events };
}

function issueMatter(db: RunnerDatabase, finding: ProjectFinding, now: Date): number | null {
  const issue = getIssue(db, finding.issue_id);
  if (!issue) return null;
  if (finding.reason === "pi_failed" && failureAlreadyReported(db, issue.id)) return null;
  return ensureIssueMatter(db, issue, now);
}

function failureAlreadyReported(db: RunnerDatabase, issueId: number): boolean {
  return Boolean(db.sqlite.query(
    "select 1 from matter_events where kind = 'issue_failed' and json_extract(payload_json, '$.issue_id') = ? limit 1").get(issueId));
}

function holdMatter(db: RunnerDatabase, projectName: string, finding: ProjectFinding, now: Date): number {
  const entityId = `${finding.project_id}:${finding.reason}`;
  const existing = matterForEntity(db, PROJECT_HOLD_ENTITY, entityId);
  if (existing !== null) return existing;
  return db.sqlite.transaction(() => {
    const again = matterForEntity(db, PROJECT_HOLD_ENTITY, entityId);
    if (again !== null) return again;
    const matter = createMatter(db, {
      title: `项目 ${projectName} 暂停（${finding.reason.replace(/^project_hold:/, "")}）`,
      originKind: PROJECT_SIGNAL_EVENT, originRef: entityId, projectId: finding.project_id, now
    });
    linkEntity(db, { matterId: matter.id, entityType: PROJECT_HOLD_ENTITY, entityId, role: "origin", now });
    appendMatterEvent(db, { matterId: matter.id, kind: "created", dedupeKey: `matter:created:${PROJECT_HOLD_ENTITY}:${entityId}`, now });
    return matter.id;
  })();
}
