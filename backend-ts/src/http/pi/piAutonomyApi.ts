import { readSelfStartCalibration } from "../../pi/actions/inboxSelfStartCalibration.ts";
/**
 * TD-3 第 11 节：放权规则接口（供 TD-5 授权页面与 TD-9 记忆页）。
 *
 * | GET   /api/pi/autonomy/rules                   规则列表，带计数、最近一次自动执行 |
 * | PATCH /api/pi/autonomy/rules/:id               改 mode（记忆页"撤销"也调这里，mode=ask） |
 * | POST  /api/pi/autonomy/rules/:id/suggestion    放开提示的回应（accept: true / false） |
 * | POST  /api/pi/autonomy/reset                   全部改回问我 |
 * | POST  /api/pi/actions/:id/flag                 对自动执行的动作标"做错了" |
 * | POST  /api/pi/actions/:id/decision             统一决策入口；approve_always 对 Inbox 动作带 scope_kind |
 * | GET/PUT /api/pi/autonomy/settings              总开关、每日上限、提示阈值 |
 *
 * 写操作只接受用户：带 `x-xuanwu-managed-execution: 1` 的托管执行者一律 403（第 6 节：Pi、分拣、插件不能写规则）。
 * 操作者取 `x-runner-actor`（缺省 `operator`），与 Inbox 接口一致。
 */
import { changeStandingInstruction, listStandingInstructions } from "../../db/repositories/pi/standingInstructions.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { isAutonomyMode, listAutonomyRules, type AutonomyRuleRecord } from "../../db/repositories/pi/autonomyRules.ts";
import { INBOX_AUTONOMY_AUTO_EXECUTED_EVENT, isReleasableInboxAction } from "../../pi/actions/inboxAutonomy.ts";
import {
  InboxAutonomySettingsError, readInboxAutonomySettings, writeInboxAutonomySettings
} from "../../pi/actions/inboxAutonomySettings.ts";
import { cleanString, type JsonObject } from "../../util/values.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { resolveInternalActionDecision } from "../work/attentionDecisionService.ts";
import {
  changeAutonomyRuleMode, flagInboxAutoAction, resetAllInboxAutonomy, respondInboxAutonomySuggestion
} from "./piAutonomyDecisions.ts";
import type { PiActionDecisionContext } from "./piActionDecision.ts";
import { registerPiSkillCandidateRoutes } from "./piSkillCandidatesApi.ts";
import { bt } from "../../i18n/text.ts";

export type PiAutonomyApiContext = PiActionDecisionContext & { database: RunnerDatabase; bus?: EventBus };

export function registerPiAutonomyRoutes(router: Router, context: PiAutonomyApiContext): void {
  router.get("/api/pi/autonomy/rules", (request) => json(ruleList(context.database, request)));
  router.patch("/api/pi/autonomy/rules/:id", (request) => patchRule(context, request));
  router.post("/api/pi/autonomy/rules/:id/suggestion", (request) => suggestionResponse(context, request));
  router.post("/api/pi/autonomy/reset", (request) => resetRules(context, request));
  router.get("/api/pi/autonomy/settings", () => json(readInboxAutonomySettings(context.database)));
  router.put("/api/pi/autonomy/settings", (request) => putSettings(context, request));
  router.post("/api/pi/actions/:id/flag", (request) => flagAction(context, request));
  router.post("/api/pi/actions/:id/decision", (request) => actionDecision(context, request));
  // ADR-XW-0101：候选技能与业务技能（按技能办的放权等级也在这里看）。
  registerPiSkillCandidateRoutes(router, context);
}

/** 写操作的操作者；托管执行者 403。 */
export function requireAutonomyUser(request: Request): string {
  if (cleanString(request.headers.get("x-xuanwu-managed-execution")) === "1") {
    throw new HttpError(403, bt("b.http.pi.piAutonomyApi.1"));
  }
  return (cleanString(request.headers.get("x-runner-actor")) || "operator").slice(0, 80);
}

function ruleList(db: RunnerDatabase, request: Request): JsonObject[] {
  const params = new URL(request.url).searchParams;
  const mode = cleanString(params.get("mode"));
  const source = cleanString(params.get("source"));
  const rules = listAutonomyRules(db, { mode: isAutonomyMode(mode) ? mode : undefined, source: source || undefined });
  const lastAuto = lastAutoRuns(db);
  return rules.map((rule) => ({
    ...ruleView(rule, lastAuto.get(rule.id) ?? ""),
    ...(rule.scope_kind === "chat" ? { self_start_calibration: readSelfStartCalibration(db, rule.source, Number(rule.scope_key), rule.action_type) } : {})
  }));
}

function ruleView(rule: AutonomyRuleRecord, lastAutoAt = ""): JsonObject {
  return {
    ...rule,
    explicit: rule.updated_by !== "",
    releasable: isReleasableInboxAction(rule.action_type),
    last_auto_at: lastAutoAt
  };
}

function lastAutoRuns(db: RunnerDatabase): Map<number, string> {
  const rows = db.sqlite.query<{ rule_id: number; at: string }, [string]>(
    `select cast(json_extract(payload_json, '$.rule_id') as integer) as rule_id, max(created_at) as at
       from pi_action_events where event_type=? and json_valid(payload_json) group by 1`
  ).all(INBOX_AUTONOMY_AUTO_EXECUTED_EVENT);
  return new Map(rows.map((row) => [Number(row.rule_id), row.at]));
}

async function patchRule(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  const mode = cleanString(body.mode);
  if (!isAutonomyMode(mode)) throw new HttpError(400, "mode must be ask, auto or deny");
  const change = context.database.transaction(() => changeAutonomyRuleMode(
    context.database, routeId(request, "rules"), mode, actor, "manual", cleanString(body.reason) || reasonHeader(request)
  )).immediate();
  return json({ rule: ruleView(change.after), before_mode: change.before.mode });
}

async function suggestionResponse(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  if (typeof body.accept !== "boolean") throw new HttpError(400, "accept must be a boolean");
  const accept = body.accept;
  const result = context.database.transaction(() => respondInboxAutonomySuggestion(
    context.database, routeId(request, "rules"), accept, actor
  )).immediate();
  return json({ rule: ruleView(result.rule), changed: result.change !== null });
}

async function resetRules(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  const changes = context.database.transaction(() => resetAllInboxAutonomy(
    context.database, actor, cleanString(body.reason) || reasonHeader(request)
  )).immediate();
  const standing = listStandingInstructions(context.database).filter((item) => item.mode === "auto");
  for (const item of standing) changeStandingInstruction(context.database, item.id, { mode: "ask" }, actor);
  return json({ reset: changes.length + standing.length, rule_ids: changes.map((change) => change.after.id) });
}

async function putSettings(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  let result: ReturnType<typeof writeInboxAutonomySettings>;
  try {
    result = writeInboxAutonomySettings(context.database, body);
  } catch (error) {
    if (error instanceof InboxAutonomySettingsError) throw new HttpError(400, error.message);
    throw error;
  }
  if (JSON.stringify(result.before) !== JSON.stringify(result.after)) {
    createPiActionEvent(context.database, {
      action_id: "autonomy_settings", actor, event_type: "inbox.autonomy_settings_updated", decision: "update",
      reason: reasonHeader(request) || "user updated autonomy settings",
      payload_json: JSON.stringify({ schema_version: "xw.inbox-autonomy.v1", before: result.before, after: result.after })
    });
  }
  return json(result.after);
}

async function flagAction(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const actor = requireAutonomyUser(request);
  const body = await objectBody(request);
  const result = context.database.transaction(() => flagInboxAutoAction(
    context.database, routeId(request, "actions", false), actor, cleanString(body.reason)
  )).immediate();
  return json({ rule: ruleView(result.rule), reverted: result.change !== null, already_flagged: result.already_flagged });
}

/** 统一决策入口：body.decision ∈ approve | approve_always | reject | request_changes | snooze | execute。 */
async function actionDecision(context: PiAutonomyApiContext, request: Request): Promise<Response> {
  const body = await objectBody(request);
  const decision = cleanString(body.decision);
  if (decision === "") throw new HttpError(400, "decision is required");
  const actor = requireAutonomyUser(request);
  const result = await resolveInternalActionDecision(context, routeId(request, "actions", false), decision, {
    ...body, actor: cleanString(body.actor) || actor
  });
  return json(result);
}

function routeId(request: Request, segment: string, numeric?: true): number;
function routeId(request: Request, segment: string, numeric: false): string;
function routeId(request: Request, segment: string, numeric = true): number | string {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const raw = decodeURIComponent(parts[parts.indexOf(segment) + 1] ?? "").trim();
  if (!numeric) {
    if (raw === "") throw new HttpError(400, "id is required");
    return raw;
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "invalid id");
  return id;
}

function reasonHeader(request: Request): string {
  return cleanString(request.headers.get("x-change-reason")).slice(0, 200);
}

export async function objectBody(request: Request): Promise<JsonObject> {
  let body: unknown;
  try { body = await parseJsonBody(request); } catch (error) {
    if (error instanceof HttpError) return {};
    throw error;
  }
  return body && typeof body === "object" && !Array.isArray(body) ? body as JsonObject : {};
}
