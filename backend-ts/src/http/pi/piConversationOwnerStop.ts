/**
 * 主人这句话是不是叫停后台正办着的某件事：在大脑回话之前核对、当场停下，再把结果告诉它（ADR-XW-0104 §8，pi/matters/ownerStopCheck.ts）。
 * 回合里和「并进正在跑的回合」的补充消息都走这里：并进来的话不在这一回合的原话里，大脑自己调 matter_stop 会因为对不上原话而失败。
 *
 * 没核对清楚的（unsettled），这一轮大脑说的话先扣下：不进流、不进总线、不落会话文件，等回合跑完看事情停没停，再放出来或换成程序照实说的话。
 * SDK 先把说完的消息交给订阅者、再写会话文件，用的是同一个对象，所以在订阅者里拿走文字，后面各处就都看不到了。
 */
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { APP_NOTICE_CUSTOM_TYPE } from "../../app/appNoticeSessionSync.ts";
import { settleOwnerStop, stopWhatOwnerCalledOff, type OwnerSaid, type OwnerStop } from "../../pi/matters/ownerStopCheck.ts";
import type { PiConversationContext, PiConversationTurn } from "./piConversationApi.ts";
import { steerActivePiConversation, type PiConversationSteerResult } from "./piConversationSteer.ts";
import { activePiRuns } from "./piConversationView.ts";

export const OWNER_STOP_CUSTOM_TYPE = "xuanwu-owner-stop";
const CHAT_LINES = 6;
const LINE_MAX = 300;
const UNDELIVERED_MS = 10 * 60_000;

type Session = PiConversationTurn["runtime"]["session"];
type AssistantMessage = Extract<Session["state"]["messages"][number], { role: "assistant" }>;
type Unsettled = { input: OwnerSaid; stop: Extract<OwnerStop, { kind: "unsettled" }> };
type Held = { last?: AssistantMessage; stops: Unsettled[]; texts: string[] };

const held = new WeakMap<Session, Held>();
/** 已经停了、但那句话没赶上并进当时的回合：它会重新开一轮，那时照实告诉大脑，不再判断一次。只认同一句话。 */
const undelivered = new Map<string, { at: number; note: string; said: string }>();

export async function stopCalledOffWork(context: PiConversationContext, turn: PiConversationTurn): Promise<void> {
  if (!turn.fromOwner) return;
  const { session } = turn.runtime;
  const note = missedNote(turn.conversation.id, turn.prompt) || await check(context, turn.conversation.id, session, turn.prompt, turn.turnID).then(({ stop, input }) => {
    if (stop.kind === "unsettled") hold(session).stops.push({ input, stop });
    return stop.kind === "none" ? "" : stop.note;
  });
  if (note) await session.sendCustomMessage({ customType: OWNER_STOP_CUSTOM_TYPE, content: note, display: false, details: {} }, { triggerTurn: false });
}

/** text 是并进回合的整段（可能带说明），said 是主人的原话。 */
export async function steerOwnerMessage(context: PiConversationContext, id: string, text: string, said: string): Promise<PiConversationSteerResult> {
  const active = activePiRuns.get(id);
  if (!active?.acceptingSteer || text.trim() === "") return "not_running";
  const { session } = active;
  const { stop, input } = await check(context, id, session, said, `steer:${crypto.randomUUID()}`);
  const unsettled = stop.kind === "unsettled" ? { input, stop } : undefined;
  // 先扣住再并进去：并进去之后它随时可能开口。
  if (unsettled) hold(session).stops.push(unsettled);
  const note = stop.kind === "none" ? "" : stop.note;
  const result = await steerActivePiConversation(id, note ? `${note}\n\n${text}` : text);
  if (result === "steered") return result;
  if (unsettled) release(session, unsettled);
  if (stop.kind === "stopped") undelivered.set(id, { at: Date.now(), note: stop.note, said: said.trim() });
  return result;
}

/** 返回 false：这条事件只有还不能给人看的文字，不要往外传。说完的消息在这里拿走文字再继续传。 */
export function passHeldReply(session: Session, event: AgentSessionEvent): boolean {
  const reply = held.get(session);
  if (!reply || !("message" in event) || event.message.role !== "assistant") return true;
  if (event.type === "message_update") return false;
  if (event.type !== "message_end") return true;
  const text = event.message.content.map((part) => part.type === "text" ? part.text : "").join("").trim();
  if (text) reply.texts.push(text);
  event.message.content = event.message.content.filter((part) => part.type !== "text");
  reply.last = event.message;
  return true;
}

/** 回合跑完：该给主人看的那段话，已经写回会话文件；没有扣着的返回 null。回合自己失败了的，照失败显示。 */
export async function settleHeldReply(context: PiConversationContext, session: Session): Promise<string | null> {
  const reply = held.get(session);
  if (!reply) return null;
  try {
    const { last } = reply;
    if (!last || session.state.errorMessage) return null;
    let text = "";
    for (const { input, stop } of reply.stops) text ||= await settleOwnerStop(context.database, input, stop);
    text ||= reply.texts.join("\n\n");
    if (!text) return null;
    const manager = session.sessionManager;
    const leaf = manager.getLeafEntry();
    // 拿走文字后空着的那条不留在模型上下文里；它的用量已经记过，补写的这条不再记。
    if (leaf?.type === "message" && leaf.message === last && leaf.parentId && !last.content.some((part) => part.type === "toolCall")) manager.branch(leaf.parentId);
    manager.appendMessage({ ...last, content: [{ type: "text", text }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
    return text;
  } finally { held.delete(session); }
}

function hold(session: Session): Held {
  let reply = held.get(session);
  if (!reply) held.set(session, reply = { stops: [], texts: [] });
  return reply;
}

function release(session: Session, unsettled: Unsettled): void {
  const reply = held.get(session);
  if (!reply) return;
  reply.stops = reply.stops.filter((item) => item !== unsettled);
  if (reply.stops.length === 0 && !reply.last) held.delete(session);
}

function missedNote(id: string, prompt: string): string {
  const missed = undelivered.get(id);
  if (!missed) return "";
  const expired = Date.now() - missed.at > UNDELIVERED_MS;
  if (!expired && !prompt.includes(missed.said)) return "";
  undelivered.delete(id);
  return expired ? "" : missed.note;
}

async function check(context: PiConversationContext, conversationId: string, session: Session, said: string, turnId: string) {
  const input: OwnerSaid = { bus: context.bus, chat: recentLines(session), conversationId, said, turnId };
  return { input, stop: await stopWhatOwnerCalledOff(context.database, input) };
}

/** 这句话之前的几句，只要说出来的文字。玄武主动推的消息（问主人的话多半在这里）也算它说的。 */
function recentLines(session: Session): Array<{ from: string; text: string }> {
  return session.state.messages.flatMap((message) => {
    const text = spoken(message).replace(/\s+/g, " ").trim();
    return text ? [{ from: message.role === "user" ? "主人" : "助理", text: text.length > LINE_MAX ? `…${text.slice(-LINE_MAX)}` : text }] : [];
  }).slice(-CHAT_LINES);
}

function spoken(message: Session["state"]["messages"][number]): string {
  if (message.role === "custom" && message.customType === APP_NOTICE_CUSTOM_TYPE) return String((message.details as { text?: unknown } | undefined)?.text ?? "");
  if (message.role !== "user" && message.role !== "assistant") return "";
  return typeof message.content === "string" ? message.content : message.content.map((part) => part.type === "text" ? part.text : "").join("");
}
