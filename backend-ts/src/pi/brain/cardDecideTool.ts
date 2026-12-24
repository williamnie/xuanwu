/**
 * 允许主 Pi 在直接对话里按用户明确指令处理/关闭待定卡片（如用户说「这张卡关掉」「先记成待办」）。
 * 复用 /api/app/cards/:id/decision 的 decideAppCard 逻辑与校验。
 * 只在用户本人在场的对话（runner_chat / *_runner_chat）里执行；分拣不注册，后台巡检等其他来源调用时直接拒绝，
 * 避免批准回复草稿等动作在没有用户表态时被代办。
 */
import { Type } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import type { EventBus } from "../../events/bus.ts";
import type { SessionContinuationSender, SessionContinuations } from "../../app/sessionContinuations.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { isTriageSource } from "../contact/notifyUserTool.ts";
import { isRunnerChatSource } from "../runnerTools/runnerChatAuthorization.ts";
import { PI_CARD_DECIDE_TOOL_NAMES } from "./brainToolNames.ts";

export { PI_CARD_DECIDE_TOOL_NAMES };

export type CardDecideToolContext = {
  source?: string;
  bus?: EventBus;
  continuations?: SessionContinuationSender;
  config?: unknown;
  providers?: unknown;
};

const cardDecideParams = () => Type.Object({
  card_id: Type.String({
    minLength: 1,
    description: "待定卡片的 id（如 own-session-link:12、proposal:xxx、own-session-done:5、precedent-ask:3、todo-offer:7，见上下文里的卡片 id 或 feed_read）"
  }),
  decision: Type.Union([
    Type.Literal("approve"),
    Type.Literal("reject"),
    Type.Literal("snooze")
  ], {
    description: "处理动作：approve（确认执行或按 choice_id 执行）、reject（拒绝/已处理/不要了）、snooze（稍后提醒）"
  }),
  choice_id: Type.Optional(Type.String({
    minLength: 1,
    description: "带 choices 选项的卡片（如 own-session-link、precedent-ask）必填，填对应选项的 id（如 done / ignore / continue / new_issue / later / not_related）"
  })),
  reason: Type.Optional(Type.Union([
    Type.Literal("handled"),
    Type.Literal("ignore"),
    Type.Literal("todo")
  ], {
    description: "拒绝收件箱提案时必填：handled（用户已自行处理）、ignore（忽略）、todo（先记成待办）"
  })),
  instruction: Type.Optional(Type.String({
    maxLength: 4000,
    description: "人工审核拒绝时的书面说明"
  }))
}, { additionalProperties: false });

/** 只能由用户本人批准的卡片：agent 原生权限请求（含「以后都允许」「本会话都允许」）。 */
const PERMISSION_CARD_KINDS = new Set(["approval", "session_approval"]);

export function createPiCardDecideTools(db: RunnerDatabase, context: CardDecideToolContext = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  return [{
    name: "card_decide",
    label: "Decide Card",
    description: "当用户在对话中明确指示如何处理某张待定卡片（例如说「这个我做了，不用管了」「先记成待办」「接着在那个会话里做」「不用发了」「稍后提醒」）时，直接执行对应的卡片决定并关闭或更新该卡片。主人叫停整件事用 matter_stop。不要在用户没明确表态时擅自替用户拍板。",
    parameters: cardDecideParams(),
    async execute(_toolCallID, rawInput) {
      const input = (rawInput ?? {}) as {
        card_id?: string;
        decision?: "approve" | "reject" | "snooze";
        choice_id?: string;
        reason?: "handled" | "ignore" | "todo";
        instruction?: string;
      };
      let details: Record<string, unknown>;
      if (!isRunnerChatSource(context.source)) {
        details = { ok: false, message: "card_decide 只能在用户本人的对话里使用：后台会话不能替用户处理卡片" };
        return { content: [{ type: "text", text: formatModelVisibleToolOutput(details) }], details } satisfies AgentToolResult<unknown>;
      }
      try {
        const cardId = String(input.card_id ?? "").trim();
        const [{ projectAppFeed }, { decideAppCard }] = await Promise.all([
          import("../../app/feedProjection.ts"),
          import("../../http/app/appDecisions.ts")
        ]);
        const projected = projectAppFeed(db);
        const item = projected.page.items.find((entry) => entry.type === "card" && entry.card.id === cardId);
        const targetKind = projected.targets.get(cardId)?.kind;
        if (!item || item.type !== "card") {
          details = { ok: false, message: `找不到待定卡片 ${cardId}（可能已经处理过了）` };
        } else if (input.decision === "approve" && targetKind && PERMISSION_CARD_KINDS.has(targetKind)) {
          // 授权卡（agent 的原生权限请求）只能由用户本人在卡片上点：卡片正文带外部文本，模型批准可能永久放行一类命令。
          details = { ok: false, message: "agent 的授权请求只能由用户本人在卡片上点选允许，card_decide 不能代为批准；可以拒绝，或请用户在卡片上点" };
        } else {
          // own-session-link 卡片只接受 approve + choice_id；如果模型传了 reject，自动映射成对应的关闭选项。
          const isOwnSessionLink = cardId.startsWith("own-session-link:");
          const decision = isOwnSessionLink && input.decision === "reject" ? "approve" : input.decision!;
          const choiceId = isOwnSessionLink && input.decision === "reject" && !input.choice_id
            ? (input.reason === "handled" ? "done" : input.reason === "todo" ? "later" : "ignore")
            : input.choice_id;
          await decideAppCard({
            database: db,
            bus: context.bus,
            continuations: context.continuations as SessionContinuations | undefined,
            config: context.config as never,
            providers: context.providers as never
          }, cardId, {
            decision,
            choice_id: choiceId,
            reason: input.reason,
            instruction: input.instruction,
            expected_updated_at: item.card.updated_at
          });
          context.bus?.publish({ type: "app.feed_changed" });
          details = { ok: true, card_id: cardId, decision, ...(choiceId ? { choice_id: choiceId } : {}) };
        }
      } catch (error) {
        details = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      return {
        content: [{ type: "text", text: formatModelVisibleToolOutput(details) }],
        details
      } satisfies AgentToolResult<unknown>;
    }
  } as ToolDefinition];
}
