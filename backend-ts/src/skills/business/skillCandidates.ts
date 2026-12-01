/**
 * ADR-XW-0101 第 3、5、7 节：候选技能。
 *
 * 候选 = 一行 pi_skill_candidates + 一张 `skill.candidate.adopt` 提案（origin 为空，不走 Inbox 放权）。
 * - 留下：用户批准提案 → adoptSkillCandidate 重新校验内容，安装为实例级技能（或更新已有技能），写授权；
 * - 删除：用户驳回提案；
 * - 讨论：App「改一下」或对话里玄武用 proposal_revise 改提案里的 skill_md / actions_json，改完仍是候选。
 * 候选状态以提案状态为准（refreshSkillCandidates 同步），归档是候选自己的状态。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { createActionProposal, getActionProposal, rejectActionProposal, type ActionProposalRecord } from "../../db/repositories/pi/actionProposals.ts";
import { changeManagedSkill, currentSkillRevision, installManagedSkill, readSkillCatalog, revisionPath } from "../managedStore.ts";
import { SkillLibraryError, skillID, type ManagedSkill } from "../managedTypes.ts";
import { parseFrontMatter } from "../registry.ts";
import { parseSkillActions, SKILL_ACTIONS_FILE, skillActionsDigest, type SkillActions } from "./skillActions.ts";
import { revokeSkillGrant, writeSkillGrant } from "./skillGrants.ts";
import { bt } from "../../i18n/text.ts";

export const SKILL_CANDIDATE_ACTION = "skill.candidate.adopt";
export const SKILL_CANDIDATE_ARCHIVE_DAYS = 14;

/** 候选技能的短名：技能正文的一级标题，没有就用技能 id（卡片标题、简报、待决清单共用）。 */
export function skillCandidateTitle(payload: Record<string, unknown>, fallback = ""): string {
  const body = String(payload.skill_md ?? "").replace(/^---\n[\s\S]*?\n---\n?/, "");
  const heading = body.match(/^#{1,3}\s+(.+?)\s*$/m)?.[1]?.trim();
  const title = heading || String(payload.skill_id ?? "") || String(payload.description ?? fallback);
  return title.length > 40 ? `${title.slice(0, 39)}…` : title;
}

export type SkillCandidateEvidence = { label: string; text: string };
export type SkillCandidateInput = {
  skill_id: string; skill_md: string; actions_json?: string; change_summary?: string;
  origin: "user" | "discovery" | "revision"; kind?: "new" | "revision"; target_skill_key?: string;
  pattern_key?: string; evidence?: SkillCandidateEvidence[]; conversation_id?: string; source_item_ids?: string[];
};
export type SkillCandidateRecord = {
  id: string; skill_id: string; kind: "new" | "revision"; target_skill_key: string; origin: string; pattern_key: string;
  proposal_id: string; conversation_id: string; evidence_json: string; status: "draft" | "kept" | "deleted" | "archived";
  created_at: string; updated_at: string; decided_at: string;
};
export type ValidatedCandidate = { skill_id: string; description: string; skill_md: string; actions_json: string; actions: SkillActions | null };

/** 校验候选内容：SKILL.md 的 name 与技能名一致、有描述；actions.json（可选）合规。 */
export function validateCandidateContent(input: { skill_id: unknown; skill_md: unknown; actions_json?: unknown }): ValidatedCandidate {
  const id = skillID(input.skill_id);
  const skillMd = typeof input.skill_md === "string" ? input.skill_md.trim() : "";
  if (!skillMd || skillMd.length > 64_000) throw new SkillLibraryError(400, bt("b.skills.business.skillCandidates.1"));
  const meta = parseFrontMatter(skillMd);
  if (meta.name !== id) throw new SkillLibraryError(400, bt("b.skills.business.skillCandidates.2", { id }));
  const description = typeof meta.description === "string" ? meta.description.trim() : "";
  if (!description) throw new SkillLibraryError(400, bt("b.skills.business.skillCandidates.3"));
  const actionsJson = typeof input.actions_json === "string" ? input.actions_json.trim() : "";
  const actions = actionsJson ? parseSkillActions(actionsJson) : null;
  return { skill_id: id, description, skill_md: `${skillMd}\n`, actions_json: actionsJson ? `${JSON.stringify(JSON.parse(actionsJson), null, 2)}\n` : "", actions };
}

export function createSkillCandidate(db: RunnerDatabase, input: SkillCandidateInput, now = new Date()): { candidate: SkillCandidateRecord; proposal: ActionProposalRecord } {
  const content = validateCandidateContent(input);
  const kind = input.kind ?? "new";
  const target = kind === "revision" ? requireInstalled(db, input.target_skill_key ?? "") : null;
  if (target && target.id !== content.skill_id) throw new SkillLibraryError(400, bt("b.skills.business.skillCandidates.4"));
  if (kind === "new" && installedByID(db, content.skill_id)) throw new SkillLibraryError(409, bt("b.skills.business.skillCandidates.5", { skill_id: content.skill_id }));
  const previous = target ? installedContent(db, target) : { skill_md: "", actions_json: "" };
  const id = crypto.randomUUID();
  const evidence = (input.evidence ?? []).slice(0, 10).map((item) => ({ label: String(item.label).slice(0, 60), text: String(item.text).slice(0, 600) }));
  const summary = bt("b.skills.business.skillCandidates.8", { value: kind === "revision" ? bt("b.skills.business.skillCandidates.6") : bt("b.skills.business.skillCandidates.7"), skill_id: content.skill_id, description: content.description }).slice(0, 300);
  const proposal = createActionProposal(db, {
    id: `skill-candidate-${id}`, skill_run_id: `skill_candidate:${id}`,
    source_item_ids: [`skill_candidate:${id}`, ...(input.source_item_ids ?? [])], summary, evidence_refs: [], confidence: 1, status: "proposed",
    actions: [{
      id: "action-1-skill-candidate-adopt", type: SKILL_CANDIDATE_ACTION, risk: "high", requires_approval: true, confidence: 1,
      summary, rationale: input.change_summary?.slice(0, 1000) || bt("b.skills.business.skillCandidates.9", { evidenceLength: evidence.length }),
      payload: {
        candidate_id: id, kind, skill_id: content.skill_id, target_skill_key: target?.key ?? "", description: content.description,
        skill_md: content.skill_md, actions_json: content.actions_json, change_summary: input.change_summary?.slice(0, 1000) ?? "",
        previous_skill_md: previous.skill_md, previous_actions_json: previous.actions_json, evidence
      }
    }]
  }, now);
  db.sqlite.run(`insert into pi_skill_candidates(id,skill_id,kind,target_skill_key,origin,pattern_key,proposal_id,conversation_id,evidence_json,status,created_at,updated_at)
    values(?,?,?,?,?,?,?,?,?,'draft',?,?)`, [id, content.skill_id, kind, target?.key ?? "", input.origin, input.pattern_key ?? "", proposal.id,
    input.conversation_id ?? "", JSON.stringify(evidence), now.toISOString(), now.toISOString()]);
  return { candidate: getSkillCandidate(db, id)!, proposal };
}

/** 玄武自动让修订生效时记在授权上的写入者（skillAutoRevision.ts）。 */
export const AUTO_REVISION_ACTOR = "xuanwu_auto_revision";
export function isAutoAdoptActor(actor: string): boolean {
  return actor === AUTO_REVISION_ACTOR;
}

/** 「留下」：由 skill.candidate.adopt 动作执行（用户批准后，或修订自动生效）。内容以提案当前 payload 为准并重新校验。 */
export async function adoptSkillCandidate(db: RunnerDatabase, payload: Record<string, unknown>, actor: string): Promise<Record<string, unknown>> {
  const candidate = getSkillCandidate(db, String(payload.candidate_id ?? ""));
  if (!candidate) throw new Error(bt("b.skills.business.skillCandidates.10"));
  if (candidate.status === "kept") throw new Error(bt("b.skills.business.skillCandidates.11"));
  const content = validateCandidateContent(payload as Parameters<typeof validateCandidateContent>[0]);
  if (content.skill_id !== candidate.skill_id) throw new Error(bt("b.skills.business.skillCandidates.12"));
  const stateDir = dirname(db.path);
  const source = { kind: "inline" as const, content: content.skill_md, ...(content.actions_json ? { files: { [SKILL_ACTIONS_FILE]: content.actions_json } } : {}) };
  let skill: ManagedSkill;
  if (candidate.kind === "revision") {
    const target = requireInstalled(db, candidate.target_skill_key);
    skill = await changeManagedSkill(stateDir, { key: target.key, expected_revision: target.revision, operation: "update", source });
  } else {
    skill = await installManagedSkill(stateDir, { id: content.skill_id, scope: "instance", source, enabled: true });
  }
  const grant = content.actions ? writeSkillGrant(db, {
    skill_key: skill.key, skill_id: skill.id, revision: skill.revision, actions_digest: skillActionsDigest(content.actions), candidate_id: candidate.id, granted_by: actor
  }) : null;
  if (!grant) revokeSkillGrant(db, skill.key, "revision_without_actions");
  setCandidateStatus(db, candidate.id, "kept");
  return { skill_key: skill.key, skill_id: skill.id, revision: skill.revision, scope: skill.scope, granted: grant !== null, level: grant ? "L1" : "knowledge" };
}

export function getSkillCandidate(db: RunnerDatabase, id: string): SkillCandidateRecord | null {
  return db.sqlite.query<SkillCandidateRecord, [string]>("select * from pi_skill_candidates where id=?").get(id) ?? null;
}

export function candidateByProposal(db: RunnerDatabase, proposalId: string): SkillCandidateRecord | null {
  return db.sqlite.query<SkillCandidateRecord, [string]>("select * from pi_skill_candidates where proposal_id=? order by created_at desc limit 1").get(proposalId) ?? null;
}

/** 候选状态跟随提案：批准 → kept，驳回 → deleted；已归档的不动。 */
export function refreshSkillCandidates(db: RunnerDatabase, now = new Date()): void {
  const rows = db.sqlite.query<{ id: string; proposal_id: string; status: string }, []>("select id, proposal_id, status from pi_skill_candidates where status='draft'").all();
  for (const row of rows) {
    const status = getActionProposal(db, row.proposal_id)?.status;
    if (status === "approved") setCandidateStatus(db, row.id, "kept", now);
    if (status === "rejected") setCandidateStatus(db, row.id, "deleted", now);
  }
}

export function listSkillCandidates(db: RunnerDatabase, filter: { status?: string; conversation_id?: string } = {}): (SkillCandidateRecord & { proposal: ActionProposalRecord | null })[] {
  refreshSkillCandidates(db);
  const where: string[] = [], args: string[] = [];
  if (filter.status) { where.push("status=?"); args.push(filter.status); }
  if (filter.conversation_id) { where.push("conversation_id=?"); args.push(filter.conversation_id); }
  return db.sqlite.query<SkillCandidateRecord, string[]>(`select * from pi_skill_candidates ${where.length ? `where ${where.join(" and ")}` : ""} order by created_at desc limit 200`)
    .all(...args).map((row) => ({ ...row, proposal: getActionProposal(db, row.proposal_id) }));
}

/** 14 天无人处理的候选归档：提案以系统身份驳回（不算用户删除），候选标 archived，可找回。 */
export function archiveStaleSkillCandidates(db: RunnerDatabase, now = new Date(), days = SKILL_CANDIDATE_ARCHIVE_DAYS): number {
  refreshSkillCandidates(db, now);
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db.sqlite.query<{ id: string; proposal_id: string }, [string]>("select id, proposal_id from pi_skill_candidates where status='draft' and created_at<?").all(cutoff);
  for (const row of rows) {
    if (getActionProposal(db, row.proposal_id)?.status === "proposed") rejectActionProposal(db, row.proposal_id, "skill_candidates", "archived");
    setCandidateStatus(db, row.id, "archived", now);
  }
  return rows.length;
}

/** 从归档或删除里找回：用原提案的最新内容重新出一张候选卡。 */
export function restoreSkillCandidate(db: RunnerDatabase, id: string, now = new Date()) {
  const candidate = getSkillCandidate(db, id);
  if (!candidate || !["archived", "deleted"].includes(candidate.status)) throw new SkillLibraryError(409, bt("b.skills.business.skillCandidates.13"));
  const payload = getActionProposal(db, candidate.proposal_id)?.actions[0]?.payload ?? {};
  return createSkillCandidate(db, {
    skill_id: candidate.skill_id, skill_md: String(payload.skill_md ?? ""), actions_json: String(payload.actions_json ?? ""),
    change_summary: String(payload.change_summary ?? ""), origin: candidate.origin as SkillCandidateInput["origin"], kind: candidate.kind,
    target_skill_key: candidate.target_skill_key, pattern_key: candidate.pattern_key, conversation_id: candidate.conversation_id,
    evidence: JSON.parse(candidate.evidence_json) as SkillCandidateEvidence[]
  }, now);
}

/** 同一模式：有待处理的候选，或被删除后没有新依据，都不再提（第 3 节）。 */
export function candidatePatternBlocked(db: RunnerDatabase, patternKey: string, newEvidenceSince: (iso: string) => number): boolean {
  if (!patternKey) return false;
  refreshSkillCandidates(db);
  const latest = db.sqlite.query<{ status: string; decided_at: string; created_at: string }, [string]>(
    "select status, decided_at, created_at from pi_skill_candidates where pattern_key=? order by created_at desc limit 1"
  ).get(patternKey);
  if (!latest) return false;
  if (latest.status === "draft" || latest.status === "kept") return true;
  return newEvidenceSince(latest.decided_at || latest.created_at) < 2;
}

function setCandidateStatus(db: RunnerDatabase, id: string, status: SkillCandidateRecord["status"], now = new Date()): void {
  db.sqlite.run("update pi_skill_candidates set status=?, updated_at=?, decided_at=? where id=?", [status, now.toISOString(), now.toISOString(), id]);
}

export function installedByID(db: RunnerDatabase, id: string): ManagedSkill | null {
  try { return readSkillCatalog(dirname(db.path)).skills.find((item) => item.id === id && item.scope === "instance") ?? null; } catch { return null; }
}

function requireInstalled(db: RunnerDatabase, key: string): ManagedSkill {
  const skill = readSkillCatalog(dirname(db.path)).skills.find((item) => item.key === key);
  if (!skill) throw new SkillLibraryError(404, bt("b.skills.business.skillCandidates.14"));
  return skill;
}

export function installedContent(db: RunnerDatabase, skill: ManagedSkill): { skill_md: string; actions_json: string } {
  const directory = revisionPath(dirname(db.path), currentSkillRevision(skill));
  const read = (name: string) => { try { return readFileSync(join(directory, name), "utf8"); } catch { return ""; } };
  return { skill_md: read("SKILL.md"), actions_json: read(SKILL_ACTIONS_FILE) };
}
