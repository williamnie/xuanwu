/**
 * v0.4.0 M2.1：主人在自己的对话里交代的事也是 Matter（M1 D3 剩下的部分）。
 * - 派活（dispatch_start）时用主人这一轮的原话建事，或挂到主人点名的那件事上；之后验收结果走主 Pi。
 * - matter_amend：主人追加或改要求时，原话写成 owner_amendment，并叫主 Pi 处理（补派额度随之清零）。
 * - matter_take_on（M2.8）：主人交代一件不用当场等的事（调研、比价、查资料），记成事项，由同一个大脑在后台回合里带工具做完、交付到这件事上
 *   （大纲 M2「无项目的后台任务：主 Pi 带工具在后台做完，结果交付到对应 Matter，不要求他在对话里等着」）。
 * 原话只认这一轮用户对话的文字；别人的消息、记忆、模型推断都写不进意图。
 */
import type { EventBus } from "../../events/bus.ts";
import { stopMatter } from "./matterStop.ts";
import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { cleanString } from "../../util/values.ts";
import { isRunnerChatSource } from "../runnerTools/runnerChatAuthorization.ts";
import { addMatterIntent, appendMatterEvent, createMatter, getMatter, linkEntity, listMatters, resolveMatterId, setMatterStatus } from "./matterStore.ts";

export type OwnerTurnContext = { source?: string; sourceTurn?: { id?: string; source?: string; userPrompt?: string } };
export const OWNER_MATTER_TOOL_NAMES = ["matter_list", "matter_amend", "matter_stop", "matter_take_on"] as const;
export const MATTER_TAKE_ON_EVENT = "take_on";
export const MATTER_AMENDED_EVENT = "owner_amended";
export const OWNER_MATTER_READ_TOOL_NAMES = ["matter_list"] as const;
const QUOTE_LIMIT = 2000;

/** 只有用户对话、且这一轮有原话时才返回原话。 */
export function ownerWords(context: OwnerTurnContext): { turnId: string; words: string } | null {
  const words = cleanString(context.sourceTurn?.userPrompt);
  const turnId = cleanString(context.sourceTurn?.id);
  return isRunnerChatSource(context.source) && turnId && words ? { turnId, words } : null;
}

/**
 * 派活后把 issue 挂到事上：点名了 matter_id 就挂过去；没点名就用主人这一轮的原话新建一件。
 * 不是主人对话（拿不到原话）时不建事，交给 T2 的派生挂靠。
 */
export function attachOwnerDispatch(db: RunnerDatabase, context: OwnerTurnContext, input: {
  issueId: number; title: string; projectId: string; matterId?: number; now?: Date;
}): number | null {
  if (input.matterId) {
    const target = resolveMatterId(db, input.matterId);
    linkEntity(db, { matterId: target, entityType: "issue", entityId: input.issueId, role: "execution", now: input.now });
    appendMatterEvent(db, { matterId: target, kind: "owner_dispatched", dedupeKey: `issue:${input.issueId}:owner_dispatched`, now: input.now, payload: { issue_id: input.issueId } });
    return target;
  }
  const owner = ownerWords(context);
  if (!owner) return null;
  return db.sqlite.transaction(() => {
    const matter = createMatter(db, { title: input.title, originKind: "owner_chat", originRef: owner.turnId, projectId: input.projectId, status: "in_progress", now: input.now });
    const quote = owner.words.slice(0, QUOTE_LIMIT);
    addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: quote, sourceText: quote, sourceRef: `chat_turn:${owner.turnId}`, now: input.now });
    linkEntity(db, { matterId: matter.id, entityType: "issue", entityId: input.issueId, role: "execution", now: input.now });
    appendMatterEvent(db, { matterId: matter.id, kind: "created", dedupeKey: `matter:created:owner_chat:${owner.turnId}:${input.issueId}`, now: input.now });
    return matter.id;
  })();
}

export function createOwnerMatterTools(db: RunnerDatabase, context: OwnerTurnContext & { bus?: EventBus; conversationID?: string; now?: () => Date } = {}): ToolDefinition[] {
  if (!isRunnerChatSource(context.source)) return [];
  const now = () => context.now?.() ?? new Date();
  return [
    tool("matter_list", "List the owner's matters that are not finished yet (id, status, title, the requester's words). Use it to find which matter the owner is talking about.",
      Type.Object({ query: Type.Optional(Type.String({ maxLength: 100 })) }, { additionalProperties: false }),
      (input: { query?: string }) => listOpen(db, cleanString(input.query))),
    tool("matter_stop", "主人说不用查了、这事不用管了、交给别人了且不用再跟进时，停止整件事及其后续补充。用 matter_list 确认编号。仅拒绝单条授权用 card_decide。",
      Type.Object({
        matter_id: Type.Integer({ minimum: 1 }),
        quote: Type.String({ minLength: 1, maxLength: QUOTE_LIMIT, description: "本轮主人明确叫停的原话" }),
        action_id: Type.Optional(Type.String({ description: "如果当前聊天也为此事申请了授权，传该动作 ID（不含 action:）。事项自己的授权自动撤回。" }))
      }, { additionalProperties: false }),
      (input: { matter_id: number; quote: string; action_id?: string }) => {
        const owner = ownerWords(context);
        if (!owner || !input.quote.trim() || !owner.words.includes(input.quote)) throw new Error("quote the owner's stop request from this turn verbatim");
        return stopMatter(db, { bus: context.bus, matterId: input.matter_id, turnId: owner.turnId, quote: input.quote, conversationId: context.conversationID,
          actionId: input.action_id, now: now() });
      }),
    tool("matter_amend",
      "The owner adds to or changes what they want for an existing matter. quote must be copied word for word from the owner's message in this turn. The main Pi then decides what to do (for example dispatch a follow-up).",
      Type.Object({
        matter_id: Type.Integer({ minimum: 1 }),
        quote: Type.String({ minLength: 1, maxLength: QUOTE_LIMIT, description: "The owner's own words from this turn, verbatim." })
      }, { additionalProperties: false }),
      (input: { matter_id: number; quote: string }) => amend(db, context, input, now())),
    tool("matter_take_on",
      "Take on something the owner asked for that they do not need to wait for here (research, comparing prices, looking things up, gathering information). It becomes a matter; you finish it in a background turn with your tools and deliver the result to the owner. Heavy coding or long-running work goes to dispatch_start instead; things you can answer right now, just answer.",
      Type.Object({
        title: Type.String({ minLength: 1, maxLength: 120, description: "Short title of the job." }),
        instruction: Type.String({ minLength: 1, maxLength: 2000, description: "What exactly to find out or produce, and what counts as done." })
      }, { additionalProperties: false }),
      (input: { title: string; instruction: string }) => takeOn(db, context, input, now()))
  ];
}

/** 主人这一轮的原话写成意图；写一条待决的 take_on 事件，叫醒大脑在后台做。 */
function takeOn(db: RunnerDatabase, context: OwnerTurnContext, input: { title: string; instruction: string }, at: Date) {
  const owner = ownerWords(context);
  if (!owner) throw new Error("only the owner's own chat turn can hand over a job");
  const quote = owner.words.slice(0, QUOTE_LIMIT);
  const matterId = db.sqlite.transaction(() => {
    const matter = createMatter(db, { title: input.title.trim(), originKind: "owner_chat", originRef: owner.turnId, status: "in_progress", now: at });
    addMatterIntent(db, { matterId: matter.id, kind: "original", requester: "owner", rawQuote: quote, sourceText: quote, sourceRef: `chat_turn:${owner.turnId}`, now: at });
    appendMatterEvent(db, { matterId: matter.id, kind: "created", dedupeKey: `matter:created:take_on:${owner.turnId}:${matter.id}`, now: at });
    appendMatterEvent(db, {
      matterId: matter.id, kind: MATTER_TAKE_ON_EVENT, dedupeKey: `matter:${matter.id}:take_on`, needsDecision: true, now: at,
      payload: { title: input.title.trim(), instruction: input.instruction.trim() }
    });
    return matter.id;
  })();
  return { ok: true, matter_id: matterId, tell_user: "已经记下，我在后台做，做好了告诉你。" };
}

function listOpen(db: RunnerDatabase, query: string) {
  const rows = listMatters(db, { limit: 200 }).filter((matter) => !query || matter.title.includes(query));
  return {
    matters: rows.slice(0, 20).map((matter) => {
      const quote = db.sqlite.query<{ raw_quote: string }, [number]>("select raw_quote from matter_intents where matter_id = ? order by id desc limit 1").get(matter.id)?.raw_quote ?? "";
      return { id: matter.id, status: matter.status, title: matter.title, project_id: matter.project_id, words: quote.slice(0, 200), updated_at: matter.updated_at };
    })
  };
}

/** 主人追加或修改已有 Matter 的要求（对话工具与 HTTP 接口共用）。 */
export function amendMatter(db: RunnerDatabase, input: {
  matterId: number;
  words: string;
  quote: string;
  sourceRef: string;
  now?: Date;
}) {
  const at = input.now ?? new Date();
  const quote = input.quote.trim().slice(0, QUOTE_LIMIT);
  const words = input.words.trim();
  if (!quote) throw new Error("quote is required");
  if (!words.includes(quote)) throw new Error("quote must be copied word for word from the owner's message in this turn");
  const matter = getMatter(db, resolveMatterId(db, input.matterId));
  if (!matter) throw new Error("matter not found");
  return db.sqlite.transaction(() => {
    const intent = addMatterIntent(db, {
      matterId: matter.id,
      kind: "owner_amendment",
      requester: "owner",
      rawQuote: quote,
      sourceText: words,
      sourceRef: input.sourceRef,
      now: at
    });
    appendMatterEvent(db, {
      matterId: matter.id,
      kind: MATTER_AMENDED_EVENT,
      dedupeKey: `matter:${matter.id}:amended:${input.sourceRef}:${intent!.id}`,
      needsDecision: true,
      now: at,
      payload: { quote }
    });
    if (matter.status === "done" || matter.status === "dropped" || matter.status === "waiting_user") {
      setMatterStatus(db, matter.id, "open", at);
    }
    return { matter: getMatter(db, matter.id)!, intent: intent! };
  })();
}

function amend(db: RunnerDatabase, context: OwnerTurnContext, input: { matter_id: number; quote: string }, at: Date) {
  const owner = ownerWords(context);
  if (!owner) throw new Error("only the owner's own chat turn can amend a matter");
  const { matter } = amendMatter(db, {
    matterId: input.matter_id,
    words: owner.words,
    quote: input.quote,
    sourceRef: `chat_turn:${owner.turnId}`,
    now: at
  });
  return { ok: true, matter_id: matter.id, tell_user: `已记下你对「${matter.title}」的新要求，玄武会按它继续办。` };
}

function tool<P extends ReturnType<typeof Type.Object>>(name: string, description: string, parameters: P, run: (input: any) => unknown): ToolDefinition {
  return {
    name, label: name, description, parameters,
    async execute(_id, input) {
      let details: unknown;
      try { details = run(input ?? {}); }
      catch (error) { details = { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details, { source: "tool_output" }) }], details };
    }
  } as ToolDefinition;
}
