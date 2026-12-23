/**
 * 打不开别人给的东西就得说（ADR-XW-0104 §7）：试过什么、要主人给什么，由程序保证，不靠模型自觉。
 *
 * 只算人交到手上的编号和链接（原话、标题、消息里有的），模型自己猜错的不算。同一个后来打开了就划掉。
 * 失败先记在内存里：模型给主人发消息时补上这一问；整个回合都没说，回合结束时程序替它问。每样东西一件事里只问一次。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { bt } from "../../i18n/text.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString } from "../../util/values.ts";
import { findRefs, refBody, refHome, restoreExactRefs } from "../inbox/exactRefs.ts";
import { readMatterView, resolveMatterId } from "./matterStore.ts";

export type FinishedTool = { name: string; args: unknown; details: unknown; text: string; isError: boolean };
type FailedLookup = { ref: string; reason: string };

/** 查东西的工具；改东西的失败另有各自的收尾。 */
const LOOKUP_TOOL = /(^|_)(read|view|get|list|search|find|fetch|open|summary|excerpt|lookup|download)(_|$)/;
/** 搜索和列表跑成功不等于打开了那样东西。 */
const SEARCH_TOOL = /(^|_)(list|search|find)(_|$)/;
const SPOKEN_EVENT_KINDS = new Set(["new_message", "owner_replied", "owner_progress"]);
/** 这句话是不是已经在向主人要什么。 */
const ASKS = /[?？]|请(你)?(确认|提供|补充|说明|指明|在动态)|需要你|要不要|告诉我|能否/;
const MAX_ASKED = 2;

const failedByDb = new WeakMap<RunnerDatabase, Map<number, Map<string, FailedLookup>>>();

export function asksOwner(text: string): boolean {
  return ASKS.test(text);
}

/** 事项会话里每个工具跑完都过一遍。 */
export function noteMatterLookup(db: RunnerDatabase, matterId: number, finished: FinishedTool): void {
  const { name, args } = target(finished);
  const outcome = lookupOutcome(name, finished);
  if (!outcome) return;
  const said = JSON.stringify(args ?? {}).toLowerCase();
  const id = resolveMatterId(db, matterId);
  for (const ref of handedRefs(db, id)) {
    if (!said.includes(refBody(ref).toLowerCase())) continue;
    const failed = failedOf(db, id);
    if (outcome.failed) failed.set(ref, { ref, reason: outcome.reason });
    else if (!SEARCH_TOOL.test(name)) failed.delete(ref);
  }
}

/** 还没打开、也没问过主人的。 */
export function openLookups(db: RunnerDatabase, matterId: number): FailedLookup[] {
  const id = resolveMatterId(db, matterId);
  const failed = failedByDb.get(db)?.get(id);
  if (!failed || failed.size === 0) return [];
  const asked = askedRefs(db, id);
  return [...failed.values()].filter((item) => !asked.has(item.ref)).slice(0, MAX_ASKED);
}

/** 要补给主人的那一问；这段话已经提到这样东西并在问了，就不重复。refs 要随消息记下来，以后不再问。 */
export function lookupQuestion(db: RunnerDatabase, matterId: number, text = ""): { question: string; refs: string[] } {
  const open = openLookups(db, matterId);
  const missing = open.filter((item) => !(asksOwner(text) && text.includes(refBody(item.ref))));
  return { question: missing.map((item) => describe(db, item)).join("\n"), refs: open.map((item) => item.ref) };
}

function describe(db: RunnerDatabase, item: FailedLookup): string {
  const host = refHome(db, item.ref);
  const ref = item.ref.length > 120 ? `${item.ref.slice(0, 119)}…` : item.ref;
  if (host && !/^https?:/i.test(item.ref)) return bt("b.pi.matters.matterLookups.askAtHost", { ref, host });
  return item.reason ? bt("b.pi.matters.matterLookups.askWithReason", { ref, reason: item.reason }) : bt("b.pi.matters.matterLookups.ask", { ref });
}

function handedRefs(db: RunnerDatabase, matterId: number): string[] {
  const view = readMatterView(db, matterId);
  if (!view) return [];
  const spoken = view.events.filter((event) => SPOKEN_EVENT_KINDS.has(event.kind)).map((event) => cleanString(event.payload.text));
  return findRefs(restoreExactRefs(db, [view.title, ...view.intents.map((intent) => intent.raw_quote), ...spoken].join("\n")));
}

function askedRefs(db: RunnerDatabase, matterId: number): Set<string> {
  return new Set(db.sqlite.query<{ ref: string }, [number]>(
    `select asked.value as ref from matter_events e, json_each(e.payload_json, '$.asked_refs') asked
     where e.matter_id=? and e.kind in ('delivered','asked_user')`
  ).all(matterId).map((row) => row.ref));
}

/** null：和查东西无关，或者只是在等批准，不算打不开。 */
function lookupOutcome(name: string, finished: FinishedTool): { failed: boolean; reason: string } | null {
  const details = finished.details && typeof finished.details === "object" ? finished.details as Record<string, unknown> : {};
  if (name === "host_shell") {
    if (details.mode !== "read_only" || finished.isError) return null;
    if (details.exit_code === 0) return { failed: false, reason: "" };
    return { failed: true, reason: shortReason(details.stderr) };
  }
  if (!LOOKUP_TOOL.test(name) || name === "capability_search" || name.startsWith("matter_")) return null;
  if (details.status === "denied") return null;
  const failed = finished.isError || details.status === "failed" || cleanString(details.error) !== "";
  return { failed, reason: failed ? shortReason(cleanString(details.error) || finished.text) : "" };
}

/** capability_invoke 只是转手，看它真正调的是哪个工具。 */
function target(finished: FinishedTool): { name: string; args: unknown } {
  if (finished.name !== "capability_invoke") return finished;
  const args = finished.args && typeof finished.args === "object" ? finished.args as { tool_id?: unknown; arguments?: unknown } : {};
  return { name: cleanString(args.tool_id).split(":").at(-1) ?? "", args: args.arguments };
}

function shortReason(value: unknown): string {
  const line = redactSensitiveText(cleanString(value)).split("\n", 1)[0]!.replace(/^capability \S+ did not complete:\s*/, "").trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function failedOf(db: RunnerDatabase, matterId: number): Map<string, FailedLookup> {
  const byMatter = failedByDb.get(db) ?? new Map<number, Map<string, FailedLookup>>();
  failedByDb.set(db, byMatter);
  const failed = byMatter.get(matterId) ?? new Map<string, FailedLookup>();
  byMatter.set(matterId, failed);
  return failed;
}
