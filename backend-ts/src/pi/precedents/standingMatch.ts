/**
 * ADR-XW-0103 §7.4：这一段里有没有用户已经说过「直接做 / 先问我 / 不用管」的事。程序判断，不调模型。
 * 对方这次明说了别的，或用户在对方之后已经说过话，设定这次不生效，照普通流程走。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { findStandingInstruction, type StandingInstruction } from "../../db/repositories/pi/standingInstructions.ts";
import { isSensitiveText, type PlannedDecision } from "../inbox/triageApply.ts";
import type { SegmentPrecedent } from "./precedentBlock.ts";
import { findPrecedents, quickMessageKind } from "./handlingCases.ts";
import { EXPLICIT_OTHER } from "./precedentCheck.ts";

/** 有设定却没自动做的原因；空串表示可以直接做。 */
export type StandingHold = "" | "ask_first" | "sensitive" | "no_project" | "own_work" | "disabled" | "failed";
export type StandingMatch = {
  instruction: StandingInstruction; person_key: string; sender_name: string; refs: string[];
  /** 由这个结论的位置出卡（或直接做） */
  index: number;
  /** 同一批交付被拆成几个结论时，其余的并进来，不另外出卡 */
  merged: number[];
  hold: StandingHold;
  precedents: SegmentPrecedent["precedents"] | null;
};
type Message = { ref: string; sender_key: string; sender_name: string; to_triage: boolean; text: string };

export function findStandingMatches(db: RunnerDatabase, input: {
  source: string; chatId: number; chatProjectId: string; segment: Message[]; decisions: PlannedDecision[]; now: Date;
}): StandingMatch[] {
  const { segment, decisions } = input;
  const senders = new Map<string, Message[]>();
  for (const message of segment) if (message.to_triage && message.sender_key) senders.set(message.sender_key, [...(senders.get(message.sender_key) ?? []), message]);
  return [...senders].flatMap(([senderKey, said]): StandingMatch[] => {
    const delivered = said.filter((message) => quickMessageKind(message.text) === "deliver");
    if (delivered.length === 0) return [];
    const last = segment.indexOf(delivered.at(-1)!);
    if (segment.slice(last + 1).some((message) => !message.to_triage) || said.some((message) => EXPLICIT_OTHER.test(message.text))) return [];
    const refs = new Set(delivered.map((message) => message.ref));
    const own = new Set(said.map((message) => message.ref));
    const covering = decisions.flatMap((decision, index) => decision.refs.some((ref) => refs.has(ref)) ? [{ decision, index }] : []);
    // 和别人的话混在一个结论里、或和用户自己的会话有关：分不开，照普通流程。
    if (covering.length === 0 || covering.some(({ decision }) => decision.related_session || decision.refs.some((ref) => !own.has(ref)))) return [];
    const projectId = covering.map(({ decision }) => decision.issue?.project_id ?? "").find(Boolean) || input.chatProjectId;
    const personKey = `${input.source}:${senderKey}`;
    const instruction = findStandingInstruction(db, personKey, "deliver", projectId);
    if (!instruction) return [];
    const texts = said.map((message) => message.text);
    const hold: StandingHold = instruction.mode === "ask" ? "ask_first"
      : covering.some(({ decision }) => decision.risk === "high") || isSensitiveText(...texts) ? "sensitive" : "";
    return [{
      instruction, person_key: personKey, sender_name: said[0]!.sender_name || instruction.person_name, hold,
      refs: [...new Set(covering.flatMap(({ decision }) => decision.refs))], index: covering.at(-1)!.index, merged: covering.slice(0, -1).map(({ index }) => index),
      precedents: findPrecedents(db, { chatId: input.chatId, personKey, kind: "deliver", now: input.now })
    }];
  });
}
