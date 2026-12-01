/**
 * "告诉 Pi"（docs/design/personal-agent-experience.md 原则 2、5.4）：在会话旁边说一句纠正，Pi 判断要改什么、改完回执、可撤销。
 *
 * 模型只负责理解这句话，执行由引擎按白名单完成，只有四种：
 * - remember_person：记下关于对方的事（person 作用域，user_explicit）；
 * - remember_project：记下关于这个会话所属项目的事（project 作用域）；
 * - bind_project：把这个会话里还没开始的工程活改到指定项目，不绑定会话；
 * - person_tier：对这个人的消息怎么处理（都过一遍 / 只当背景 / 不看）；
 * - mark_done：这个会话里开着的待办 / 还没开始的工程活已经办完或不用做了（只能是列出来的那几件）。
 * 其他请求只回答，不动手。每次改动在 pi_action_events 记一条（action_id = tell:<uuid>），撤销按它恢复原状。
 */
import { createHash } from "node:crypto";
import type { RunnerDatabase } from "../../db/database.ts";
import { getInboxChat, type InboxChatRecord } from "../../db/repositories/inbox/inboxChats.ts";
import { latestCounterpartSenderKey } from "../../db/repositories/inbox/inboxEvents.ts";
import { findInboxPerson, setInboxPersonTier } from "../../db/repositories/inbox/inboxPeople.ts";
import { rememberPiMemoryItem } from "../../db/repositories/pi.ts";
import { createPiActionEvent } from "../../db/repositories/pi/actions.ts";
import { getProject, listProjects } from "../../db/repositories/projects.ts";
import { cleanString } from "../../util/values.ts";
import { closeChatItems, openChatItems } from "../inbox/replyClose.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { USER_TELL_SOURCE, reusableMemoryRejection } from "../memory/memoryPolicy.ts";
import { modelJson, OnboardingError as TellError } from "../onboarding/onboardingErrors.ts";
import { neutralize } from "../inbox/triageContext.ts";
import { profileSummaryLine } from "../projectProfile/profileFields.ts";
import { getProjectProfile } from "../../db/repositories/projectProfiles.ts";
import { bt } from "../../i18n/text.ts";

export { TellError };
export const TELL_SCHEMA_ID = "tell.v1";
export const TELL_EVENT = "tell.applied";
const TELL_MAX = 500;
const TIERS = ["triage", "context_only", "excluded"] as const;
export type TellAction = "none" | "remember_person" | "remember_project" | "bind_project" | "person_tier" | "mark_done";
export type TellChange =
  | { kind: "memory"; memory_id: string; content: string }
  | { kind: "bind_project"; chat_id: number; after: string; issues: Array<{ id: number; before: string }> }
  | { kind: "person_tier"; source: string; person_key: string; before: string; after: string }
  | { kind: "closed"; closed_id: string; titles: string[] };
export type TellResult = { reply: string; action: TellAction; receipt: string; undo_id: string };

export const TELL_SYSTEM_PROMPT = `你是用户的个人助理 Pi。用户在看某段消息时对你说了一句话，多半是在纠正你或告诉你一件事。说中文，回复一句话。
从下面选一个 action：
- remember_person：用户在说对方这个人的长期事实或偏好（"孟浩是做落地页的""他说的'上线'一般指 dev"）。text 用第三人称写清楚，不超过 60 字。
- remember_project：用户在说这个会话所属项目的事实（"这个项目的 dev 用 ./deploy.sh dev"）。text 同上。
- bind_project：用户纠正这件工程活的项目（只移动本会话里未开始的工程活，不绑定会话）（"不是 movo-web，是 movo-website"）。project_id 必须照抄项目列表里的 id。
- person_tier：用户说以后怎么对待这个人的消息。tier 取 triage（都过一遍）、context_only（只当背景，不分拣）、excluded（完全不看）。
- mark_done：用户说会话里某件开着的事已经办完或不用做了（"部署好了""这个不用做了"）。refs 照抄"开着的事"里的 ref。
- none：其他情况，只在 reply 里回答；你不能替用户发消息、改权限、花钱或删东西。
没有对方（群聊）时不要选 remember_person / person_tier；会话没有项目时不要选 remember_project。不用的字段填空字符串。
只输出一个 JSON 对象：{"reply":"…","action":"none","text":"","project_id":"","tier":"","refs":[]}。不要输出 JSON 以外的文字。`;

export const TELL_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false, required: ["reply", "action", "text", "project_id", "tier", "refs"],
  properties: {
    reply: { type: "string" },
    action: { type: "string", enum: ["none", "remember_person", "remember_project", "bind_project", "person_tier", "mark_done"] },
    text: { type: "string" }, project_id: { type: "string" }, tier: { type: "string", enum: ["", ...TIERS] }, refs: { type: "array", items: { type: "string" } }
  }
};

type TellContext = { chat: InboxChatRecord | null; person: { source: string; key: string; name: string } | null; projectId: string };

export function tellContext(db: RunnerDatabase, chatId: number): TellContext {
  const chat = chatId > 0 ? getInboxChat(db, chatId) : null;
  const key = chat?.chat_type === "direct" ? latestCounterpartSenderKey(db, chat.id) : "";
  const person = chat && key ? findInboxPerson(db, chat.source, key) : null;
  return { chat, person: chat && key ? { source: chat.source, key, name: person?.display_name || key } : null, projectId: chat?.project_id ?? "" };
}

export function tellUserPrompt(db: RunnerDatabase, context: TellContext, text: string): string {
  const projects = listProjects(db).map((project) => {
    const line = profileSummaryLine(getProjectProfile(db, project.id)?.fields);
    return `- ${project.id}（${project.name || project.id}）${line ? `：${line}` : ""}`;
  });
  return neutralize([
    `会话：${context.chat ? `${context.chat.label || context.chat.chat_key}（${context.chat.chat_type === "direct" ? "单聊" : "群聊"}）` : "（没有）"}`,
    `对方：${context.person?.name || "（没有）"}`,
    `会话所属项目：${context.projectId || "（没有）"}`,
    "开着的事：", ...(context.chat ? openChatItems(db, context.chat.id).map((item) => `- ${item.ref}：${item.title}`) : []),
    "项目列表：", ...projects.slice(0, 40),
    `用户说：${text}`
  ].join("\n"));
}

export function parseTellOutput(raw: unknown): { reply: string; action: TellAction; text: string; project_id: string; tier: string; refs: string[] } {
  const value = modelJson(raw);
  const actions: TellAction[] = ["remember_person", "remember_project", "bind_project", "person_tier", "mark_done"];
  return {
    reply: cleanString(value.reply).slice(0, 300) || bt("b.pi.tell.tellPi.1"),
    action: actions.includes(value.action as TellAction) ? value.action as TellAction : "none",
    text: cleanString(value.text).slice(0, 120),
    project_id: cleanString(value.project_id),
    tier: (TIERS as readonly string[]).includes(cleanString(value.tier)) ? cleanString(value.tier) : "",
    refs: Array.isArray(value.refs) ? value.refs.map((ref) => cleanString(ref)).filter(Boolean) : []
  };
}

export async function tellPi(
  db: RunnerDatabase, input: { text: unknown; chatId: number; actor: string; model?: TriageModel; signal?: AbortSignal; now?: Date }
): Promise<TellResult> {
  const text = cleanString(input.text);
  if (!text) throw new TellError(400, bt("b.pi.tell.tellPi.2"));
  if (text.length > TELL_MAX) throw new TellError(400, bt("b.pi.tell.tellPi.3", { TELL_MAX }));
  if (!input.model) throw new TellError(409, bt("b.pi.tell.tellPi.4"));
  const context = tellContext(db, input.chatId);
  if (input.chatId > 0 && !context.chat) throw new TellError(404, bt("b.pi.tell.tellPi.5"));
  const response = await input.model({
    systemPrompt: TELL_SYSTEM_PROMPT, userPrompt: tellUserPrompt(db, context, text), schema: TELL_OUTPUT_SCHEMA,
    schemaId: TELL_SCHEMA_ID, attempt: 1, signal: input.signal ?? new AbortController().signal
  });
  const parsed = parseTellOutput(response.output);
  const now = input.now ?? new Date();
  const change = applyTell(db, context, parsed, text, cleanString(input.actor) || "operator", now);
  if (!change) return { reply: parsed.reply, action: "none", receipt: "", undo_id: "" };
  const undoId = `tell:${crypto.randomUUID()}`;
  createPiActionEvent(db, {
    action_id: undoId, actor: cleanString(input.actor) || "operator", event_type: TELL_EVENT, reason: parsed.action,
    payload_json: JSON.stringify({ said: text.slice(0, 200), change })
  });
  return { reply: parsed.reply, action: parsed.action, receipt: receiptOf(db, change), undo_id: undoId };
}

function applyTell(db: RunnerDatabase, context: TellContext, parsed: ReturnType<typeof parseTellOutput>, said: string, actor: string, now: Date): TellChange | null {
  const { chat, person } = context;
  switch (parsed.action) {
    case "remember_person":
      if (!person || !parsed.text) return null;
      return remember(db, "person", `${person.source}:${person.key}`, "person_fact", parsed.text, said, actor, now);
    case "remember_project":
      if (!context.projectId || !parsed.text) return null;
      return remember(db, "project", context.projectId, "project_fact", parsed.text, said, actor, now);
    case "bind_project": {
      if (!chat || !getProject(db, parsed.project_id)) return null;
      return db.transaction(() => {
        const issues = db.sqlite.query<{ id: number; project_id: string }, [string]>(
          "select id, project_id from issues where status='triage' and source_turn_id=?"
        ).all(`inbox_chat:${chat.id}`);
        for (const issue of issues) db.sqlite.run("update issues set project_id=?, updated_at=? where id=?", [parsed.project_id, now.toISOString(), issue.id]);
        return {
          kind: "bind_project" as const, chat_id: chat.id, after: parsed.project_id, issues: issues.map((issue) => ({ id: issue.id, before: issue.project_id }))
        };
      }).immediate();
    }
    case "person_tier": {
      if (!person || !parsed.tier) return null;
      const before = findInboxPerson(db, person.source, person.key)?.tier_override ?? "";
      if (before === parsed.tier) return null;
      setInboxPersonTier(db, person.source, person.key, parsed.tier as typeof TIERS[number], now);
      return { kind: "person_tier", source: person.source, person_key: person.key, before, after: parsed.tier };
    }
    case "mark_done": {
      if (!chat || parsed.refs.length === 0) return null;
      const record = closeChatItems(db, chat.id, parsed.refs, { actor, why: bt("b.pi.tell.tellPi.6", { value: said.slice(0, 40) }), by: "tell", now });
      return record ? { kind: "closed", closed_id: record.undo_id, titles: record.items.map((item) => item.title) } : null;
    }
    default:
      return null;
  }
}

function remember(db: RunnerDatabase, scope: string, scopeId: string, kind: string, content: string, said: string, actor: string, now: Date): TellChange | null {
  const memoryKey = `tell.${kind}.${createHash("sha256").update(`${scopeId}\n${content}`).digest("hex").slice(0, 12)}`;
  if (reusableMemoryRejection({ content, kind, memoryKey, scope, confidence: "high", source: USER_TELL_SOURCE, userAuthorized: true, authority: "user_explicit" })) return null;
  const memory = rememberPiMemoryItem(db, {
    id: crypto.randomUUID(), scope, scope_id: scopeId, memory_key: memoryKey, kind, content, layer: "long_term", confidence: "high",
    authority: "user_explicit", authorized_by: actor, authorized_at: now.toISOString(), source_type: USER_TELL_SOURCE, source_id: "tell",
    citation_type: "tell", citation_id: "tell", citation_label: bt("b.pi.tell.tellPi.6", { value: said.slice(0, 40) })
  }, { reenable: true }); // 用户亲口又说了一遍：撤销 / 遗忘过的同一句话可以重新记
  return { kind: "memory", memory_id: memory.id, content };
}

const TIER_WORDS = (): Record<string, string> => ({ triage: bt("b.pi.tell.tellPi.7"), context_only: bt("b.pi.tell.tellPi.8"), excluded: bt("b.pi.tell.tellPi.9"), "": bt("b.pi.tell.tellPi.10") });

function receiptOf(db: RunnerDatabase, change: TellChange): string {
  if (change.kind === "memory") return bt("b.pi.tell.tellPi.11", { content: change.content });
  if (change.kind === "bind_project") {
    const name = getProject(db, change.after)?.name || change.after;
    return bt("b.pi.tell.tellPi.12", { issuesLength: change.issues.length, name });
  }
  if (change.kind === "closed") return bt("b.pi.tell.tellPi.14", { value: change.titles.join(bt("b.pi.tell.tellPi.13")) });
  return bt("b.pi.tell.tellPi.15", { value: TIER_WORDS()[change.after] });
}
