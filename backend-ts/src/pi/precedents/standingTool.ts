/**
 * ADR-XW-0103 §7.4：用户在自己的对话里说「以后这种你直接做，不用问我」。
 * 只认用户这一句原话：来源必须是用户对话，原话里要有长期的意思；别人的消息、记忆、模型推断都触发不了。
 */
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { getProject } from "../../db/repositories/projects.ts";
import {
  changeStandingInstruction, getStandingInstruction, listStandingInstructions, saveStandingInstruction, type StandingInstruction, type StandingMode
} from "../../db/repositories/pi/standingInstructions.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";
import { isSensitiveText } from "../inbox/triageApply.ts";
import { isRunnerChatSource } from "../runnerTools/runnerChatAuthorization.ts";
import { actionFamily } from "./precedentCheck.ts";

type Context = { source?: string; sourceTurn?: { id?: string; userPrompt?: string } };
type Params = { operation: "list" | "set" | "revoke"; person?: string; action?: string; mode?: StandingMode; project_id?: string; id?: number };

/** 原话里要有「以后都这样」的意思，一次性的「直接部署吧」不算。 */
const LASTING = /以后|今后|往后|下次|每次|一律|都(?:直接|不用|别|先)|不用(?:再)?问|别(?:再)?问|做错了|撤销|取消|改回|from now on|always|every time|in (?:the )?future|next time|don'?t ask|stop asking|revoke|undo/i;
const NAMES_PROD = /正式|生产|线上|上线|\bprod(?:uction)?\b|\blive\b/i;

const parameters = () => Type.Object({
  operation: Type.Union([Type.Literal("list"), Type.Literal("set"), Type.Literal("revoke")]),
  person: Type.Optional(Type.String({ maxLength: 120, description: bt("b.pi.precedents.tool.person") })),
  action: Type.Optional(Type.String({ maxLength: 80, description: bt("b.pi.precedents.tool.action") })),
  mode: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("ask"), Type.Literal("ignore")], { description: bt("b.pi.precedents.tool.mode") })),
  project_id: Type.Optional(Type.String({ maxLength: 120, description: bt("b.pi.precedents.tool.project") })),
  id: Type.Optional(Type.Integer({ minimum: 1, description: bt("b.pi.precedents.tool.id") }))
}, { additionalProperties: false });

export function createStandingTools(db: RunnerDatabase, context: Context): ToolDefinition[] {
  const tool: ToolDefinition<ReturnType<typeof parameters>> = {
    name: "standing_instruction", label: bt("b.pi.precedents.tool.label"), description: bt("b.pi.precedents.tool.description"), parameters: parameters(),
    async execute(_id, params) {
      let details: Record<string, unknown>;
      try { details = run(db, context, params as Params); }
      catch (error) { details = { saved: false, reason: error instanceof Error ? error.message : String(error) }; }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  };
  return [tool as unknown as ToolDefinition];
}

function run(db: RunnerDatabase, context: Context, params: Params): Record<string, unknown> {
  if (params.operation === "list") return { instructions: listStandingInstructions(db).map((item) => view(db, item)) };
  const words = cleanString(context.sourceTurn?.userPrompt);
  if (!isRunnerChatSource(context.source) || !cleanString(context.sourceTurn?.id) || !LASTING.test(words)) throw new Error(bt("b.pi.precedents.tool.notAsked"));
  const actor = `user:chat:${cleanString(context.sourceTurn?.id)}`;
  if (params.operation === "revoke" || params.id) {
    const current = getStandingInstruction(db, params.id ?? 0);
    if (!current?.active) throw new Error(bt("b.pi.precedents.tool.missing"));
    if (params.mode === "auto") assertAllowed(current.action_label, words);
    const changed = changeStandingInstruction(db, current.id, params.operation === "revoke" ? { revoke: true } : { mode: params.mode ?? "ask" }, actor)!;
    return { saved: true, instruction: view(db, changed), tell_user: standingText(db, changed) };
  }
  const mode = params.mode ?? "auto", action = cleanString(params.action);
  const person = findPerson(db, cleanString(params.person));
  if (mode !== "ignore" && !action) throw new Error(bt("b.pi.precedents.tool.noAction"));
  if (mode === "auto") assertAllowed(action, words);
  const projectId = cleanString(params.project_id);
  if (projectId && !getProject(db, projectId)) throw new Error(bt("b.pi.precedents.tool.noProject"));
  const saved = saveStandingInstruction(db, {
    person_key: person.key, person_name: person.name, message_kind: "deliver", project_id: projectId, action_label: action, mode, user_words: redactSensitiveText(words)
  }, actor);
  return { saved: true, instruction: view(db, saved), tell_user: standingText(db, saved) };
}

/** 不含正式环境、删除、花钱、给别人发消息；正式环境要用户点名。 */
function assertAllowed(action: string, words: string): void {
  const family = actionFamily(action);
  if (family === "reply" || isSensitiveText(action)) throw new Error(bt("b.pi.precedents.tool.forbidden"));
  if (family === "deploy_prod" && !NAMES_PROD.test(words)) throw new Error(bt("b.pi.precedents.tool.prod"));
}

function findPerson(db: RunnerDatabase, name: string): { key: string; name: string } {
  if (!name) throw new Error(bt("b.pi.precedents.tool.noPerson"));
  const rows = db.sqlite.query<{ source: string; person_key: string; display_name: string }, []>("select source, person_key, display_name from inbox_people where display_name<>''").all();
  const exact = rows.filter((row) => row.display_name === name);
  const found = exact.length ? exact : rows.filter((row) => row.display_name.includes(name));
  if (found.length === 0) throw new Error(bt("b.pi.precedents.tool.unknownPerson", { name }));
  if (found.length > 1) throw new Error(bt("b.pi.precedents.tool.manyPeople", { names: found.slice(0, 5).map((row) => `${row.display_name}（${row.source}）`).join("、") }));
  return { key: `${found[0]!.source}:${found[0]!.person_key}`, name: found[0]!.display_name };
}

/** 生效后复述范围。 */
export function standingText(db: RunnerDatabase, item: StandingInstruction): string {
  const who = item.person_name || item.person_key, project = item.project_id ? getProject(db, item.project_id)?.name || item.project_id : "";
  const what = project ? bt("b.pi.precedents.standing.whatProject", { who, project }) : bt("b.pi.precedents.standing.what", { who });
  return bt(`b.pi.precedents.standing.${item.active ? item.mode : "revoked"}`, { what, action: item.action_label });
}

function view(db: RunnerDatabase, item: StandingInstruction) {
  return { id: item.id, person: item.person_name, project_id: item.project_id, action: item.action_label, mode: item.mode, active: item.active,
    uses: item.uses, last_used_at: item.last_used_at, text: standingText(db, item) };
}
