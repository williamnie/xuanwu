import { redactSensitiveText } from "../../util/redact.ts";
import { requestOf, type ChangeRow } from "../packages/delivery/changeRow.ts";
import { filesOf } from "../attachments.ts";
import { hm } from "../clock.ts";
import type { Core } from "../core.ts";
import type { Issue } from "../packages/issues/book.ts";
import type { Turn } from "../turn.ts";

/** 只读一张卡，不顺手同步看板。没有这个口子就照旧交给主脑。 */
export const peekIssue = (core: Core, id: number): Issue | undefined => core.packages.find(pack => pack.peekIssue)?.peekIssue?.(id);

const ASK = "(?:咋样|怎么样|怎样|如何|到哪(?:一?步|儿|里)?|(?:做|办|进行)到哪(?:一?步|儿|里)?|(?:什么|啥)(?:进度|情况|状态)|(?:进度|状态|情况)(?:咋样|怎么样|如何)?|(?:做|办)?(?:好|完)了?[吗没]|(?:做|办)完了?[吗没]|完成了?[吗没])";
/** 后半句只能是主人自己看到的状态，出现别的意思就不算纯查询。 */
const SAW = "(?:[，,、\\s]+我看(?:到|着|见)?(?:它|这个|这)?(?:好像|现在|还)?(?:是|在|显示)?(?:等待|等着|等|待|正在|已经)?(?:验收|复核|复查|评审|审核|放行|排队|处理|做|跑|完成)(?:了|中|呢|吗|啊)?)?";
const ZH = new RegExp(`^(?:请问|问下|问一下|看下|看一下|查下|查一下)?\\s*(?:issue\\s*)?[#＃]?\\s*([1-9]\\d{0,14})\\s*(?:号)?\\s*(?:现在|目前)?\\s*${ASK}\\s*了?(?:呀|啊|呢)?${SAW}\\s*[？?。!！~～]*$`, "i");
const EN = /^(?:how(?:'s| is)|what(?:'s| is) the (?:status|progress) of|status of)\s+(?:issue\s*#?|#)\s*([1-9]\d{0,14})(?:\s+(?:going|doing|coming along))?\s*[?.!]*$/i;

/** 整句只是在问一张卡的进度才认。带别的话、只有一个数字、没写是哪张的，都不认。 */
export function progressNumber(body: string): number | undefined {
  const match = ZH.exec(body.trim()) ?? EN.exec(body.trim());
  return match ? Number(match[1]) : undefined;
}

const short = (text: string) => { const line = redactSensitiveText(text).replace(/\s+/g, " ").trim(); return line.length > 120 ? `${line.slice(0, 120)}…` : line; };

type View = NonNullable<ReturnType<NonNullable<Core["changes"]>["forJob"]>>;
/** 交付上写着的那一次执行、那份评审，库里真有才算。只有个编号的，不能说谁在做、谁有意见。 */
function factsOf({ store }: Core, view: View) {
  const attempt = !!store.get("select 1 from delivery_attempts where attempt_id=? and delivery_id=? and rev=?", view.attemptId, view.deliveryId, view.rev);
  // 派回去补做以后，评审编号挪到了 prior 上。
  const id = view.verdict?.reviewId ?? view.verdict?.audit?.prior, key = `change:${view.candidateId}`;
  const row = id ? store.get<{ phase: string; source_key: string; said: number }>("select phase, source_key, outcome_json is not null said from deliveries where delivery_id=? and kind='review'", id) : undefined;
  // 评审要是对着现在这一版做的。补做时版本已经换了，只看有没有过这份评审。
  const mine = !!row && (row.source_key === key || row.source_key.startsWith(`${key}-`));
  return { attempt, reviewed: row?.phase === "done" && !!row.said, opinion: mine && row.phase === "done" && !!row.said, reviewing: mine && !["done", "failed", "stopped"].includes(row.phase) };
}
type Facts = ReturnType<typeof factsOf>;

/** 聊天派活的申请没有 Issue 号，只认原申请和看板当前共同持有的映射。 */
function belongs(core: Core, issue: Issue, view: View) {
  if (view.deliveryId !== issue.deliveryId || view.jobRef !== issue.job) return false;
  if (view.issue) return view.issue.id === issue.id && view.issue.rev === issue.rev && view.issue.act === issue.act;
  if (view.source !== "chat" || issue.deliveryVersion !== view.version || !issue.act) return false;
  const job = Number(view.jobRef.slice(1));
  const row = core.store.get<ChangeRow>(`select * from deliveries where delivery_id=? and version=? and job_id=?
    and kind='change' and source_key like 'change:chat:%' and attempt_id=?`, view.deliveryId, view.version, job, view.attemptId);
  if (!row) return false;
  const request = requestOf(row);
  return request.source === "chat" && request.act === issue.act &&
    core.packages.find(p => p.peekIssue)?.chatProjection?.(issue.id, view.deliveryId, view.version, job, request.target.nodeId) === true;
}

/** 看板和交付各读一遍，中间变了就重读一次。 */
function read(core: Core, id: number) {
  const once = () => {
    const issue = peekIssue(core, id), found = issue?.job ? core.changes?.forJob(Number(issue.job.slice(1))) : undefined;
    // 跟看板同步时一样严：交付、活、卡、改到第几版、哪次点头，差一样就是别的活，它的阶段和原因都不能借。
    const mine = !!issue && !!found && belongs(core, issue, found);
    const view = mine ? found : undefined, stray = !!issue && !mine && !!(found || issue.deliveryId);
    const facts = view && factsOf(core, view);
    return { issue, view, facts, stray, mark: JSON.stringify([issue && [issue.rev, issue.status, issue.job, issue.deliveryId, issue.deliveryVersion, issue.updated], view && [view.deliveryId, view.version, view.attemptId], facts]) };
  };
  let now = once();
  for (let i = 0; i < 2; i++) {
    const again = once();
    if (again.mark === now.mark) return { ...again, steady: true };
    now = again;
  }
  return { ...now, steady: false };
}

type Line = [zh: string, en: string];
const NOTHING: Line = ["你现在不用操作。", "Nothing for you to do right now."];

const UNSURE: Line = ["执行结果还没核清。", "The result hasn’t been confirmed yet."];

function delivery(core: Core, view: View, facts: Facts): Line[] {
  const { phase, verdict, reviewState, attemptId } = view, why = view.reason ? short(view.reason) : "";
  const because: Line[] = why ? [[`原因：${why}`, `Reason: ${why}`]] : [];
  if (view.reconnecting) return [["干活的电脑没连上，做到哪一步还没核清，连回来会接着核对。", "The worker computer is offline, so I can’t confirm how far it got. I’ll check again once it reconnects."]];
  if (!facts.attempt || phase === "unknown") return [UNSURE];
  if (reviewState === "repairing" && facts.reviewed) return [["评审提了问题，原作者正在补做，做完还要再复核。", "The review found problems and the original author is fixing them. It will be reviewed again after that."], NOTHING];
  switch (phase) {
    case "preparing": return [["正在核对项目，还没开始改。", "Checking the project. No changes yet."], NOTHING];
    case "editing": return [["作者正在做，还没交回。", "The author is still working on it."], NOTHING];
    case "capturing": return [["作者刚停手，正在核对实际改了什么。", "The author just stopped. I’m checking what actually changed."], NOTHING];
    case "checking": {
      if (!verdict?.awaitingReview) return [["作者已经交回，还没验收，正在等我核对。", "The author has handed it back. It hasn’t been accepted yet; I still need to check it."], NOTHING];
      if (!facts.opinion) return [["作者已经交回，但独立评审的意见没核实到，还不算通过。", "The author has handed it back, but I can’t confirm the independent review’s opinion, so it hasn’t passed."], NOTHING];
      const later = core.store.get<{ said_at: number }>("select said_at from inbox where state='scheduled' and key=?", `change-review:${attemptId}:${verdict.reviewId}`);
      return [["作者已经交回，独立评审也有了意见，正在等我判断是否需要继续修改，还不算通过。", "The author has handed it back and the independent review is in. I still need to decide whether it needs more changes, so it hasn’t passed yet."],
        ...(later ? [[`我 ${hm(later.said_at)} 再处理。`, `I’ll get back to it at ${hm(later.said_at)}.`] as Line] : []), NOTHING];
    }
    case "reviewing": return !facts.reviewing ? [["作者已经交回，独立评审的情况还没核实到，没有结论。", "The author has handed it back. I can’t confirm where the independent review stands, so there’s no conclusion yet."], NOTHING] : [["作者已经交回，独立评审正在看，还没有结论。", "The author has handed it back. The independent review is still running, with no conclusion yet."], NOTHING];
    case "verifying": return [["作者已经交回，正在验收，还没有结论。", "The author has handed it back and it’s being verified. No conclusion yet."], NOTHING];
    case "ready": return [["改好了，后面的推送或上线还没做，等确认。", "The change is ready. Pushing or deploying it is still waiting for confirmation."]];
    case "accepted": return [["技术验收通过，还没放行，等你决定。", "It passed the technical check but hasn’t been released. That’s your call."]];
    case "blocked": return [["停下来了，没有通过。", "It stopped and has not passed."], ...because, ["等你看一眼。", "It needs you to take a look."]];
    case "failed": return [["没做成。", "It failed."], ...because, ["等你看一眼。", "It needs you to take a look."]];
    case "stopped": return [["已经叫停，没有做完。", "It was stopped before finishing."]];
    case "delivered": return [["交付已经核实完成。", "The delivery is verified and done."]];
    case "manual": return [["你已经自己处理完了。", "You’ve already handled this yourself."]];
    default: return [UNSURE];
  }
}

/** 放回待定、重新排队的，看它以前那个活停成什么样，别说成没开过工。 */
function before(core: Core, issue: Issue): Line {
  const state = core.jobs.state(Number(issue.job!.slice(1)))?.state;
  return state === "running" ? ["放回待定了，但做它的那边还没确认停住。", "Moved back to triage, but the work hasn’t been confirmed as stopped."]
    : state === "stopped" ? ["做到一半停了，现在放回待定，没有做完。", "It was stopped partway and moved back to triage, unfinished."]
    : ["之前开过工，现在放回待定，没有在做。", "Work had started earlier. It’s back in triage and nobody is working on it now."];
}

function lines(core: Core, issue: Issue, view: View | undefined, facts: Facts | undefined): Line[] {
  const note = short(issue.note), why: Line[] = note ? [[`看板上写着：${note}`, `The board says: ${note}`]] : [];
  if (issue.status === "triage") return [issue.job ? before(core, issue) : ["还在待定，没有开工。", "Still in triage. Work hasn’t started."], ...why];
  if (issue.status === "queued") return [issue.job ? ["重新排上队了，还没接着做。", "Queued again. Work hasn’t resumed yet."] : ["在排队，还没开工。", "Queued. Work hasn’t started."], ...(issue.waiting ? [[short(issue.waiting), short(issue.waiting)] as Line] : [])];
  if (issue.status === "cancelled") return [["已经取消了。", "Cancelled."]];
  if (issue.status === "done") return [["已经结单。", "Closed."], ...why];
  if (view && facts) return delivery(core, view, facts);
  return issue.status === "doing" ? [["正在做，还没交回。", "In progress, not handed back yet."], NOTHING] : [["停在等你这一步。", "It’s waiting for you."], ...why];
}

/** 不问模型，也不改任何东西。不是纯查询、找不到这张卡，就返回空，照旧交给主脑。 */
export function ownerProgress(core: Core, turn: Turn): string | undefined {
  const [mail] = turn.mails;
  if (turn.from !== "owner" || turn.mails.length !== 1 || mail.who !== "owner" || mail.note || mail.todo || filesOf(mail).length) return undefined;
  const id = progressNumber(mail.body);
  if (!id) return undefined;
  const { issue, view, facts, stray, steady } = read(core, id);
  if (!issue) return undefined;
  const en = core.language === "en", at = en ? 1 : 0;
  // 交付库才是执行的来源。看板没跟上时只说核实过的，不拿旧的那边下结论。
  // 没在做的卡，上一轮的活已经不相干，照看板说。
  const idle = ["triage", "queued", "cancelled", "done"].includes(issue.status);
  const same = steady && (idle || !stray && (!view || !issue.deliveryVersion || issue.deliveryVersion === view.version));
  const said = (same || !view ? lines(core, issue, same ? view : undefined, facts) : delivery(core, view, facts!)).map(line => line[at]).join(en ? " " : "");
  if (same) return en ? `#${id}: ${said}` : `#${id} ${said}`;
  const now = hm(core.clock.now());
  return en ? `#${id}, as of ${now}: ${view ? said : "the board and the work record don’t match yet."} The board and the work record are out of step, so I’m still confirming the latest status.`
    : `#${id} 截至 ${now}：${view ? said : "看板和执行记录对不上。"}看板和执行记录还没对齐，最新状态还在核实。`;
}
