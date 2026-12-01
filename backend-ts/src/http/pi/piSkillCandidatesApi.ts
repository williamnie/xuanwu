/**
 * ADR-XW-0101：候选技能与业务技能的接口。
 *
 * | GET  /api/pi/skill-candidates?status=&conversation_id=  候选列表（含提案内容） |
 * | POST /api/pi/skill-candidates/:id/restore              找回已归档 / 已删除的候选（重新出卡） |
 * | POST /api/pi/skill-candidates/discover                 立即总结一次（不等 2 天） |
 * | GET/PUT /api/pi/skill-candidates/settings              总结开关与间隔天数 |
 * | GET  /api/pi/business-skills                           已授权的业务技能，带各处的放权等级 |
 * | POST /api/pi/business-skills/:key/revoke               撤销授权（之后分拣不再出按技能办的卡） |
 *
 * 「留下」「删除」直接用候选提案的批准 / 驳回接口（/api/pi/action-proposals/:id/approve|reject）。
 * 写操作只接受用户；托管执行者 403。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { listAutonomyRules } from "../../db/repositories/pi/autonomyRules.ts";
import { brainModelConfigured, createBrainModel } from "../../pi/brain/brainModel.ts";
import type { TriageModel } from "../../pi/inbox/triageRunner.ts";
import { getSkillCandidate, listSkillCandidates, restoreSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { candidateRevisionState, startCandidateRevision } from "../../skills/business/skillCandidateRevision.ts";
import { getActionProposal } from "../../db/repositories/pi/actionProposals.ts";
import { reviseProposal } from "../../app/reviseProposal.ts";
import { readSkillDiscoverySettings, runSkillDiscovery, writeSkillDiscoverySettings } from "../../skills/business/skillDiscovery.ts";
import { authorizedBusinessSkills, revokeSkillGrant } from "../../skills/business/skillGrants.ts";
import { SkillLibraryError } from "../../skills/managedTypes.ts";
import { cleanString } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { requireAutonomyUser } from "./piAutonomyApi.ts";
import { grantAdoptedSkillAutonomy } from "./piAutonomyDecisions.ts";
import { bt } from "../../i18n/text.ts";

export type PiSkillCandidatesContext = { database: RunnerDatabase; skillDiscoveryModel?: TriageModel; skillRevisionModel?: TriageModel; awaitDiscovery?: boolean };

let discovering: Promise<unknown> | null = null;

export function registerPiSkillCandidateRoutes(router: Router, context: PiSkillCandidatesContext): void {
  router.get("/api/pi/skill-candidates", (request) => {
    const params = new URL(request.url).searchParams;
    return json({ candidates: listSkillCandidates(context.database, {
      status: cleanString(params.get("status")) || undefined, conversation_id: cleanString(params.get("conversation_id")) || undefined
    }).map(candidateView) });
  });
  router.get("/api/pi/skill-candidates/settings", () => json(readSkillDiscoverySettings(context.database)));
  router.put("/api/pi/skill-candidates/settings", async (request) => {
    requireAutonomyUser(request);
    const body = await objectBody(request);
    try {
      return json(writeSkillDiscoverySettings(context.database, {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(body.interval_days !== undefined ? { interval_days: Number(body.interval_days) } : {})
      }));
    } catch (error) { throw new HttpError(400, error instanceof Error ? error.message : bt("b.http.pi.piSkillCandidatesApi.1")); }
  });
  router.post("/api/pi/skill-candidates/discover", async (request) => {
    requireAutonomyUser(request);
    const model = context.skillDiscoveryModel ?? (brainModelConfigured(context.database, "skill_discovery") ? createBrainModel(context.database, "skill_discovery") : null);
    if (!model) throw new HttpError(409, bt("b.http.pi.piSkillCandidatesApi.2"));
    // 模型起草要几十秒到几分钟，超过网关的等待时间：后台跑，结果写进候选与账本（origin=skill）。
    if (discovering) return json({ status: "running" }, { status: 202 });
    discovering = runSkillDiscovery(context.database, model)
      .catch((error) => console.warn("[skills] manual discovery failed:", error instanceof Error ? error.message : error))
      .finally(() => { discovering = null; });
    if (context.awaitDiscovery) await discovering;
    return json({ status: "started" }, { status: 202 });
  });
  router.post("/api/pi/skill-candidates/:id/revise", async (request) => {
    requireAutonomyUser(request);
    const candidate = getSkillCandidate(context.database, routeParam(request, "skill-candidates"));
    if (!candidate) throw new HttpError(404, bt("b.http.pi.piSkillCandidatesApi.3"));
    if (getActionProposal(context.database, candidate.proposal_id)?.status !== "proposed") throw new HttpError(409, bt("b.http.pi.piSkillCandidatesApi.4"));
    const instruction = cleanString((await objectBody(request)).instruction);
    if (!instruction) throw new HttpError(400, bt("b.http.pi.piSkillCandidatesApi.5"));
    const started = startCandidateRevision(context.database, candidate.proposal_id, instruction, reviseProposal, context.skillRevisionModel);
    return json({ status: started ? "revising" : "already_revising" }, { status: 202 });
  });
  router.post("/api/pi/skill-candidates/:id/restore", (request) => {
    requireAutonomyUser(request);
    try {
      const { candidate, proposal } = restoreSkillCandidate(context.database, routeParam(request, "skill-candidates"));
      return json({ candidate, proposal_id: proposal.id });
    } catch (error) { throw libraryError(error); }
  });
  router.get("/api/pi/business-skills", () => {
    const rules = listAutonomyRules(context.database).filter((rule) => rule.action_type.startsWith("skill.run:"));
    return json({ skills: authorizedBusinessSkills(context.database).map(({ skill, grant, actions, digest }) => ({
      key: skill.key, id: skill.id, revision: skill.revision, actions_digest: digest, granted_by: grant.granted_by, granted_at: grant.granted_at,
      trigger: actions.trigger, params: actions.params, commands: actions.commands, issues: actions.issues, replies: actions.replies, limits: actions.limits,
      rules: rules.filter((rule) => rule.action_type === `skill.run:${skill.id}`).map((rule) => ({
        id: rule.id, scope_kind: rule.scope_kind, label: rule.label, mode: rule.mode, level: rule.mode === "auto" ? "L2" : rule.mode === "deny" ? "off" : "L1",
        streak: rule.streak, approved_count: rule.approved_count, auto_runs: rule.auto_runs
      }))
    })) });
  });
  // 用户 2026-11-19 定：留下的技能直接办。给在这之前已留下的技能补上自动规则，也可在设置里重新打开。
  router.post("/api/pi/business-skills/:key/autonomy", (request) => {
    const actor = requireAutonomyUser(request);
    const key = routeParam(request, "business-skills");
    const found = authorizedBusinessSkills(context.database).find((item) => item.skill.key === key);
    if (!found) throw new HttpError(404, bt("b.http.pi.piSkillCandidatesApi.6"));
    const changes = grantAdoptedSkillAutonomy(context.database, { id: found.skill.id, actions: found.actions }, actor);
    return json({ key, rules: changes.map((change) => ({ id: change.after.id, scope_kind: change.after.scope_kind, mode: change.after.mode })) });
  });
  router.post("/api/pi/business-skills/:key/revoke", async (request) => {
    const actor = requireAutonomyUser(request);
    const key = routeParam(request, "business-skills");
    if (!authorizedBusinessSkills(context.database).some((item) => item.skill.key === key)) throw new HttpError(404, bt("b.http.pi.piSkillCandidatesApi.6"));
    revokeSkillGrant(context.database, key, `revoked by ${actor}: ${cleanString((await objectBody(request)).reason).slice(0, 150)}`);
    return json({ revoked: true, key });
  });
}

function candidateView(row: ReturnType<typeof listSkillCandidates>[number]) {
  const action = row.proposal?.actions[0];
  const payload = action?.payload ?? {};
  return {
    id: row.id, skill_id: row.skill_id, kind: row.kind, origin: row.origin, status: row.status, target_skill_key: row.target_skill_key,
    conversation_id: row.conversation_id, created_at: row.created_at, decided_at: row.decided_at, evidence: safeJson(row.evidence_json),
    proposal_id: row.proposal_id, proposal_status: row.proposal?.status ?? "", proposal_updated_at: row.proposal?.updated_at ?? "",
    description: payload.description ?? "", change_summary: payload.change_summary ?? "", skill_md: payload.skill_md ?? "", actions_json: payload.actions_json ?? "",
    previous_skill_md: payload.previous_skill_md ?? "", previous_actions_json: payload.previous_actions_json ?? "",
    result: action?.result ?? null, error: action?.error ?? "", revision: candidateRevisionState(row.proposal_id)
  };
}

function routeParam(request: Request, segment: string): string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const value = decodeURIComponent(parts[parts.indexOf(segment) + 1] ?? "").trim();
  if (!value) throw new HttpError(400, "id is required");
  return value;
}

function libraryError(error: unknown): HttpError {
  if (error instanceof SkillLibraryError) return new HttpError(error.status, error.message);
  return error instanceof HttpError ? error : new HttpError(500, error instanceof Error ? error.message : String(error));
}

export async function objectBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await parseJsonBody(request);
    return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
  } catch { return {}; }
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return []; }
}
