import type { SessionProjection } from "@earendil-works/pi-coding-agent";
import { contentSize, RECENT_MAX, SUMMARY_MAX } from "./budget.ts";
import { headOf, recentLines, tailOf } from "./tokens.ts";

export type Said = SessionProjection["messages"][number];
/** 会话里的一条，编号是会话文件里的条目编号，重启后还对得上。 */
export interface Item { id: string; message: Said }
export const LETTER = "letter";

/** 原对话只增不改，这里只记下一次给模型看哪些。能存进文件，丢了就从库里重来。 */
export interface Trim {
  /** 从哪一条开始看，前面的不再带。 */
  cut?: string;
  /** 前面那些的整理稿或者从库里摘的前情。 */
  memo?: string;
  /** 这一回合里收起来的早先几步。 */
  gone: string[];
  /** 太长、只留头尾的，各留多少。 */
  clips: Record<string, number>;
}
export const whole = (): Trim => ({ gone: [], clips: {} });

export const itemsOf = (projection: SessionProjection): Item[] => projection.entries.flatMap(({ sourceEntry, messages }) =>
  messages.filter(message => message.role !== "system").map((message, i) => ({ id: i ? `${sourceEntry.id}.${i}` : sourceEntry.id, message })));

export const isLetter = ({ message }: Item) => message.role === "custom" && message.customType === LETTER || message.role === "user";
export const mailsOf = ({ message }: Item): number[] => message.role === "custom" && message.customType === LETTER ? (message.details as { mails?: number[] } | undefined)?.mails ?? [] : [];

const EACH = 14;
export function sizeOfSaid(message: Said): number {
  if (message.role === "compactionSummary" || message.role === "branchSummary") return EACH + contentSize(message.summary);
  if (message.role === "bashExecution") return EACH + contentSize(message.command) + contentSize(message.output);
  return EACH + contentSize(message.content as string);
}
const sum = (items: Item[]) => items.reduce((total, item) => total + sizeOfSaid(item.message), 0);

const memoItem = (id: string, text: string): Item => ({ id, message: { role: "custom", customType: "memo", content: text, display: false, timestamp: 0 } });

/** 工具结果留头留尾，中间写明省了多少、去哪里看。来信从来不截。 */
function clip({ id, message }: Item, max: number): Item {
  if (message.role !== "toolResult" || contentSize(message.content) <= max) return { id, message };
  const text = message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n"), images = message.content.filter(part => part.type === "image");
  const room = Math.max(40, max - 80), pictures = images.length && contentSize(images) <= room / 2 ? images : [];
  const left = room - contentSize(pictures), head = headOf(text, Math.floor(left * 0.7)), tail = tailOf(text.slice(head.length), Math.floor(left * 0.3));
  const hidden = text.length - head.length - tail.length;
  const note = [...(hidden > 0 ? [`【程序】中间约 ${hidden} 个字没有放进来。要用就再调一次 ${message.toolName}，分段读`] : []), ...(images.length > pictures.length ? [`【程序】${images.length - pictures.length} 张图没有放进来`] : [])].join("\n");
  return { id, message: { ...message, content: [{ type: "text", text: [head, note, tail].filter(Boolean).join("\n") }, ...pictures] } };
}

/** 收起来的几步写成一句话，免得它以为没做过又做一遍。 */
function goneNote(items: Item[]): string {
  const used = new Map<string, number>();
  for (const { message } of items) if (message.role === "toolResult") used.set(message.toolName, (used.get(message.toolName) ?? 0) + 1);
  return `【程序】这一回合前面有 ${items.filter(item => item.message.role === "assistant").length} 步收起来了，都已经做过：${[...used].map(([name, n]) => n > 1 ? `${name} ${n} 次` : name).join("、") || "没有用工具"}。做成了什么看眼前情况，拿不准先查，不要重做。`;
}

/** 按 trim 摆出给模型看的那些。同样的输入每次都一样，缓存才用得上。 */
export function apply(items: Item[], trim: Trim): Item[] {
  const from = trim.cut ? Math.max(0, items.findIndex(item => item.id === trim.cut)) : 0;
  const gone = new Set(trim.gone), out: Item[] = trim.memo ? [memoItem("memo", trim.memo)] : [];
  let folded: Item[] = [];
  const unfold = () => { if (folded.length) out.push(memoItem(`${folded[0].id}~`, goneNote(folded))); folded = []; };
  for (const item of items.slice(from)) {
    if (gone.has(item.id)) { folded.push(item); continue; }
    unfold();
    out.push(item.id in trim.clips ? clip(item, trim.clips[item.id]) : item);
  }
  unfold();
  return out;
}

/** 一封信到下一封信之前算一轮，不从中间切。 */
export function rounds(items: Item[]): Item[][] {
  const out: Item[][] = [];
  for (const item of items) if (!out.length || isLetter(item)) out.push([item]); else out.at(-1)!.push(item);
  return out;
}
/** 模型说的一次话，和它叫的工具的全部结果，要留一起留。 */
function steps(items: Item[]): Item[][] {
  const out: Item[][] = [];
  for (const item of items) {
    if (item.message.role === "assistant") out.push([item]);
    else if (item.message.role === "toolResult" && out.length) out.at(-1)!.push(item);
  }
  return out;
}

/** 早先的工具结果最多留这么多。 */
const OLD = 2_000, FOLDED = 600, LEAST = 300;
/** 说明和工具再占地方，只要硬上限还容得下，最近的原话也留这么多。 */
const RECENT_MIN = 4_000;

export interface Room {
  /** 这一回合从哪一条开始。 */
  turnFrom: number;
  /** 消息一共最多占多少，超过就不能发。 */
  hard: number;
  /** 最好压到多少。 */
  soft: number;
  recent?: number;
}

/** 从尾巴往前挑，完整的一轮一轮留，不超过上限。返回留下的第一条在哪。 */
export function recentFrom(items: Item[], upTo: number, max: number, clips: Record<string, number>, from = 0): number {
  let at = upTo, left = max;
  for (const round of rounds(items.slice(from, upTo)).reverse()) {
    const size = sum(round.map(item => item.id in clips ? clip(item, clips[item.id]) : item));
    if (size > left) break;
    left -= size;
    at -= round.length;
  }
  return at;
}

/**
 * 放不下了，在本机收紧，不问模型。先丢最早的整轮，再收这一回合里早先的结果和步骤，最后才截最新的结果。
 * 正在办的来信一个字都不截：截掉的可能正好是“先别做”。放不下就照样超着，由外面拆开或者留着。
 */
export function tighten(items: Item[], old: Trim, { turnFrom, hard, soft, recent = RECENT_MAX }: Room, memo: () => string): Trim {
  const trim: Trim = { ...old, gone: [...old.gone], clips: { ...old.clips } };
  const start = old.cut ? Math.max(0, items.findIndex(item => item.id === old.cut)) : 0;
  const now = items.slice(turnFrom), size = () => sum(apply(now, { ...trim, cut: undefined, memo: undefined }));
  const clipTo = (item: Item, max: number) => { if (sizeOfSaid(item.message) > max) trim.clips[item.id] = Math.min(max, trim.clips[item.id] ?? Infinity); };

  for (const item of items.slice(start, turnFrom)) if (item.message.role === "toolResult") clipTo(item, OLD);
  // 前面的整轮：留得下的最近几轮。切点动了才换前情。
  const at = recentFrom(items, turnFrom, Math.min(recent, Math.max(soft - size(), Math.min(RECENT_MIN, hard - size() - SUMMARY_MAX))), trim.clips, start);
  if (at > start) { trim.cut = items[at]?.id ?? old.cut; trim.memo = memo(); }
  const fixed = trim.memo ? sizeOfSaid(memoItem("", trim.memo).message) : 0, kept = sum(apply(items.slice(at, turnFrom), { gone: trim.gone, clips: trim.clips }));
  const room = hard - fixed - kept;

  if (size() > room) {
    const all = steps(now).filter(step => !step.every(item => trim.gone.includes(item.id))), last = all.at(-1);
    // 收一次就多收些，免得下一步又满、每次都换一份。
    const goal = room * 0.7;
    for (const step of all) { if (step === last || size() <= goal) break; for (const item of step) if (item.message.role === "toolResult") clipTo(item, FOLDED); }
    for (const step of all) { if (step === last || size() <= goal) break; trim.gone.push(...step.map(item => item.id)); }
    const squeeze = (list: Item[]) => {
      // 从最长的截起，短的尽量不动。
      for (const item of [...list].sort((a, b) => sizeOfSaid(b.message) - sizeOfSaid(a.message))) {
        const over = size() - room;
        if (over <= 0) return;
        clipTo(item, Math.max(LEAST, Math.min(sizeOfSaid(item.message), trim.clips[item.id] ?? Infinity) - over - 100));
      }
    };
    squeeze((last ?? []).filter(item => item.message.role === "toolResult"));
  }
  // 还是放不下，前情自己也缩，但那一行说明和最近几句尽量在。
  if (trim.memo) {
    const over = size() + sizeOfSaid(memoItem("", trim.memo).message) + kept - hard;
    if (over > 0) trim.memo = recentLines(trim.memo, Math.max(200, contentSize(trim.memo) - over)) || undefined;
  }
  return trim;
}
