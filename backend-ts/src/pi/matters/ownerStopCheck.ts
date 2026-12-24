/**
 * 主人开口之后、大脑回话之前：手上正有活时，单独问一次「这句话是不是叫停其中一件」（ADR-XW-0104 §8）。
 *
 * 2026-12-23 #396：主人说「你不用再查这个了」，大脑回「明白，不再查」，却没有调 matter_stop，后台照跑。长提示词里写着规则也没用，
 * 而回复是边想边显示的，事后再纠正主人已经看到「停了」。所以先核对、先停下，再让它回话，它说停了就是真的停了。
 *
 * 只在确实有活时问，只给它看这几件；原话和指的是哪件都由程序核对。核对不出来的（没分清哪件、派出去的任务还在跑、没答成）
 * 叫 unsettled：这一轮的回复先扣着，settleOwnerStop 看事情到底停没停，再决定放出来，还是由程序照实说（piConversationOwnerStop.ts）。
 */
import type { EventBus } from "../../events/bus.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { bt } from "../../i18n/text.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { errorMessage } from "../../util/values.ts";
import { openActions } from "../actions/actionReturns.ts";
import { createBrainModel } from "../brain/brainModel.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { OWNER_STOP_SYSTEM, ownerStopInput, parseOwnerStop, type ChatLine, type OwnerStopWork } from "./matterQuestionPrompts.ts";
import { getMatter, isClosedStatus, ownerStopped, resolveMatterId } from "./matterStore.ts";
import { openLinkedIssues, stopMatter } from "./matterStop.ts";
import { activeMatterWork } from "./matterWork.ts";

const TIMEOUT_MS = 8_000;
const WORK_LIMIT = 8;
const ASKED_WITHIN_MS = 24 * 3_600_000;
const DOING = { running: "正在后台办", waiting_approval: "在等主人批准一步操作", queued: "马上要办" } as const;

export type OwnerSaid = { bus?: EventBus; chat: Array<Omit<ChatLine, "at">>; conversationId: string; now?: Date; said: string; turnId: string };
/** note 是要告诉大脑的事实，可以为空。 */
export type OwnerStop =
  | { kind: "none" }
  | { kind: "stopped"; matterId: number; note: string }
  | { kind: "unsettled"; reason: "which" | "tasks_running" | "unchecked"; matterIds: number[]; note: string };
type Work = OwnerStopWork & { matterId: number };

export async function stopWhatOwnerCalledOff(db: RunnerDatabase, input: OwnerSaid, injected?: TriageModel): Promise<OwnerStop> {
  let work: Work[] = [];
  try {
    const now = input.now ?? new Date();
    work = stoppableWork(db, now);
    if (work.length === 0) return { kind: "none" };
    const model = injected ?? createBrainModel(db, "owner_stop_check", { maxTokens: 1_000, timeoutMs: TIMEOUT_MS, maxRetries: 0, reasoning: "low" });
    const { output } = await model({
      schema: {}, schemaId: "owner_stop_check.v1", attempt: 1, signal: AbortSignal.timeout(TIMEOUT_MS), systemPrompt: OWNER_STOP_SYSTEM,
      userPrompt: ownerStopInput({ said: input.said, chat: input.chat, work: work.map(({ matterId: _, ...item }) => item) })
    });
    const verdict = parseOwnerStop(output, input.said, work.map((item) => item.ref));
    if (verdict.kind === "none") return verdict;
    if (verdict.kind === "unsure") return { kind: "unsettled", reason: "which", matterIds: ids(work), note: unclearNote(work) };
    if (verdict.kind === "stop") {
      const target = work.find((item) => item.ref === verdict.ref)!;
      const issues = openLinkedIssues(db, target.matterId);
      if (issues.length > 0) return { kind: "unsettled", reason: "tasks_running", matterIds: [target.matterId], note: linkedIssuesNote(target, issues) };
      stopMatter(db, { bus: input.bus, matterId: target.matterId, turnId: input.turnId, quote: verdict.quote, now });
      return { kind: "stopped", matterId: target.matterId, note: stoppedNote(db, target.matterId, input.conversationId) };
    }
    console.warn("[matters] owner stop check gave an unusable answer");
  } catch (error) {
    console.warn("[matters] owner stop check failed:", errorMessage(error));
  }
  return work.length > 0 ? { kind: "unsettled", reason: "unchecked", matterIds: ids(work), note: "" } : { kind: "none" };
}

/**
 * 回合跑完了，事情停下来没有。返回空字符串：回复可以照常给主人看；否则用返回的这段话代替它。
 * 没核对成的再问一次：这回答得上来，普通的话就照常放行，不会因为一次小故障把主人的问题吞掉。
 */
export async function settleOwnerStop(db: RunnerDatabase, input: OwnerSaid, stop: Extract<OwnerStop, { kind: "unsettled" }>, injected?: TriageModel): Promise<string> {
  const stopped = (id: number) => ownerStopped(db, id) || (stop.reason === "tasks_running" && isClosedStatus(getMatter(db, resolveMatterId(db, id))?.status));
  if (stop.matterIds.some(stopped)) return "";
  if (stop.reason === "tasks_running") {
    const [id] = stop.matterIds;
    return bt("b.pi.matters.ownerStopCheck.tasksRunning", { title: titleOf(db, id!), tasks: openLinkedIssues(db, id!).map((issue) => `#${issue}`).join("、") });
  }
  if (stop.reason === "which") return bt("b.pi.matters.ownerStopCheck.which", { list: stillGoing(db, stop.matterIds) });
  const again = await stopWhatOwnerCalledOff(db, input, injected);
  if (again.kind === "none") return "";
  if (again.kind === "stopped") return bt("b.pi.matters.ownerStopCheck.stopped", { title: titleOf(db, again.matterId) });
  return again.reason === "unchecked" ? bt("b.pi.matters.ownerStopCheck.unchecked", { list: stillGoing(db, again.matterIds) }) : settleOwnerStop(db, input, again);
}

const ids = (work: Work[]) => work.map((item) => item.matterId);
const titleOf = (db: RunnerDatabase, id: number) => getMatter(db, resolveMatterId(db, id))!.title;
const stillGoing = (db: RunnerDatabase, matterIds: number[]) => matterIds.map((id) => `- ${titleOf(db, id)}`).join("\n");

/** 后台正办着的，和最近一天问过主人、还在等他答的。 */
function stoppableWork(db: RunnerDatabase, now: Date): Work[] {
  const active = activeMatterWork(db, now);
  const asked = db.sqlite.query<{ id: number; question: string }, [string]>(`
    select m.id, json_extract(e.payload_json, '$.question') as question from matters m join matter_events e on e.id = (
      select id from matter_events where matter_id = m.id and kind = 'asked_user' order by id desc limit 1)
    where m.merged_into = 0 and m.status = 'waiting_user' and e.created_at >= ? order by e.id desc
  `).all(new Date(now.getTime() - ASKED_WITHIN_MS).toISOString());
  const questions = new Map(asked.map((row) => [row.id, row.question]));
  return [...new Set([...active.map((item) => item.matter_id), ...asked.map((row) => row.id)])].slice(0, WORK_LIMIT).map((id, index) => {
    const item = active.find((entry) => entry.matter_id === id);
    const words = db.sqlite.query<{ raw_quote: string }, [number]>("select raw_quote from matter_intents where matter_id = ? order by id limit 1").get(id)?.raw_quote ?? "";
    return {
      matterId: id, ref: `w${index + 1}`, title: titleOf(db, id), words: words.slice(0, 200), people: peopleIn(db, id),
      doing: item ? DOING[item.state] : "在等主人回答", step: item?.step.slice(0, 200) ?? "", asked: questions.get(id)?.slice(0, 200) ?? ""
    };
  });
}

function peopleIn(db: RunnerDatabase, matterId: number): string[] {
  return db.sqlite.query<{ actor: string }, [number]>(`
    select distinct x.actor from matter_links l join external_events x on l.entity_type = 'external_event' and l.entity_id = cast(x.id as text)
    where l.matter_id = ? and x.is_self = 0 and x.actor <> '' limit 5
  `).all(matterId).map((row) => row.actor);
}

const HEAD = "[系统核对，不是主人说的话]";
const facts = (value: unknown) => formatUntrustedContent(value, "tool_output");

function stoppedNote(db: RunnerDatabase, matterId: number, conversationId: string): string {
  return [
    `${HEAD} 主人这句话叫停的事，已经停掉了：后台不再办，等他批准的也撤了。直接告诉他停了，不用再调 matter_stop，也别再问要不要继续。`,
    facts({ stopped: { matter_id: matterId, title: titleOf(db, matterId) } }),
    ...(openActions(db, conversationId).length > 0 ? ["这段对话里另有你提交、还在等批准的动作，这次没有动。是为同一件事提的，用 card_decide 拒掉。"] : [])
  ].join("\n");
}

function linkedIssuesNote(target: Work, issues: number[]): string {
  return [
    `${HEAD} 主人这句话是在叫停下面这件事，但它派出去的任务还在跑，所以现在还没有停。先用 issue_status_update 把这些任务标成 cancelled，再用 matter_stop，都成功了才能说停了。`,
    facts({ not_stopped_yet: { matter_id: target.matterId, title: target.title, running_issues: issues } })
  ].join("\n");
}

function unclearNote(work: Work[]): string {
  return [
    `${HEAD} 主人这句话像是在叫停下面的某一件，但没能确定是哪件，所以什么都没有停。能确定就用 matter_stop 停掉那一件；不能就问他是哪件。没停成之前不要说已经停了。`,
    facts({ still_going: work.map((item) => ({ matter_id: item.matterId, title: item.title, doing: item.doing })) })
  ].join("\n");
}
