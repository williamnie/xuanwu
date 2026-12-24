/**
 * 玄武此刻在后台办的事（ADR-XW-0104 §8）。对话里的现状摘要、matter_list、叫停前的核对都看这一份，
 * 不会一边在跑、一边说「我没在查东西」（2026-12-23 #396：对话里只看得到卡片和 issue，看不到自己后台的回合）。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi/actions.ts";
import { openActions } from "../actions/actionReturns.ts";
import { MATTER_CONVERSATION_PREFIX, matterConversationId, matterIdOfConversation } from "./matterSessionStore.ts";
import { getMatter, isClosedStatus, mergedFamily, pendingMatterEvents, resolveMatterId } from "./matterStore.ts";
import { activeMatterTurns } from "./matterTurns.ts";

export type MatterWorkState = "running" | "waiting_approval" | "queued";
export type MatterWork = {
  matter_id: number; title: string; state: MatterWorkState;
  /** 最近一步：正在等批准的，或刚做过的动作，当时写的理由。 */
  step: string;
  approvals: string[];
};

const STEP_RECENT_MS = 30 * 60_000;
const ORDER: MatterWorkState[] = ["running", "waiting_approval", "queued"];

export function activeMatterWork(db: RunnerDatabase, now = new Date()): MatterWork[] {
  const running = new Set([...activeMatterTurns(db)].filter(([, turn]) => !turn.signal.aborted).map(([id]) => resolveMatterId(db, id)));
  const waiting = db.sqlite.query<{ conversation_id: string }, [string]>(`
    select distinct conversation_id from pi_actions where conversation_id glob ? and status in ('pending', 'snoozed', 'approved', 'executing')
  `).all(`${MATTER_CONVERSATION_PREFIX}*`).map((row) => matterIdOfConversation(row.conversation_id));
  const ids = new Set([...running, ...[...waiting, ...pendingMatterEvents(db, 500).map((event) => event.matter_id)]
    .flatMap((id) => id === null ? [] : [resolveMatterId(db, id)])]);
  return [...ids].flatMap((id): MatterWork[] => {
    const matter = getMatter(db, id);
    if (!matter || (isClosedStatus(matter.status) && !running.has(id))) return [];
    const conversations = mergedFamily(db, id).map(matterConversationId);
    const approvals = conversations.flatMap((conversation) => openActions(db, conversation));
    const state = running.has(id) ? "running" : approvals.length > 0 ? "waiting_approval" : "queued";
    const last = approvals.at(-1) ?? lastStep(db, conversations, now);
    return [{ matter_id: id, title: matter.title, state, step: last ? firstLine(getPiAction(db, last)?.rationale ?? "") : "", approvals }];
  }).sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.matter_id - a.matter_id);
}

function lastStep(db: RunnerDatabase, conversations: string[], now: Date): string | undefined {
  return db.sqlite.query<{ id: string }, [string, string]>(`
    select id from pi_actions where conversation_id in (select value from json_each(?)) and rationale <> '' and updated_at >= ? order by updated_at desc, id desc limit 1
  `).get(JSON.stringify(conversations), new Date(now.getTime() - STEP_RECENT_MS).toISOString())?.id;
}

const firstLine = (text: string) => text.split("\n", 1)[0]!.trim();
