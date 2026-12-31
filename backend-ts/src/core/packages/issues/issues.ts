import { chinese, fixed } from "../../words.ts";
import { basename, dirname, join } from "node:path";
import { Type } from "typebox";
import { parseSessionTitle, sessionTitleSystemPrompt, type SessionTitleContext } from "../../../pi/runtime/sessionTitlePrompt.ts";
import { packaged } from "../../release.ts";
import { usageFrom } from "../../usage.ts";
import type { Brain } from "../../model.ts";
import type { Attachments } from "../../attachments.ts";
import { MINUTE, stamp } from "../../clock.ts";
import type { Receipt } from "../../journal.ts";
import type { Host, JobState, Level, Package, PhoneDevice } from "../../package.ts";
import { Busy, Refused } from "../../turn.ts";
import { type CodeCommit, MOST, several, type Speed } from "../code.ts";
import type { RunSteps } from "../codeSteps.ts";
import type { Projects } from "../projects/book.ts";
import { Book, type Draft, idOf, type Issue, refOf, type Status, STATUS, type Then } from "./book.ts";
import { integrationRoot } from "./integration.ts";
import { issuePhone } from "./phone.ts";
import { detailOf, type IssueRun, manualNote, reviewNote, reviewState, stepsOf } from "./runs.ts";
import { archived } from "./archive.ts";
import { nameOf, ownerReason, quota, type Wait, waiting } from "./quota.ts";
import { manualDraft } from "./issueDraft.ts";
import { conclude } from "./conclude.ts";

export type { Issue, Status, Then } from "./book.ts";
export type { ManualIssue } from "./issueDraft.ts";

export interface IssuesOptions {
  contracts?: import("./diagnosis.ts").ContractDesk;
  dir: string; now(): number;
  /** 一台电脑的主目录，不知道就不返回。 */
  home(machine: string): string | undefined;
  /** 只有 Codex 新开会话、需要起名时才用。 */
  brain?(): Brain;
  attachments?(): Attachments;
  /** 主人自己的 AI 正在那个项目里干活，就说是哪个会话。 */
  own(machine: string, project: string): { id: string; who: string; title: string } | undefined;
  /** 项目插件记的。拔掉了就不返回，issue 按最后知道的目录做。 */
  projects?(): Projects | undefined;
  /** 一台电脑同时最多几个代码活。不给就是两个。 */
  most?(machine: string): number;
  /** 那台还派不派得下，派不下说为什么。不给就只数自己派出去的。 */
  room?(machine: string): string | undefined;
  /** 一个代码活的过程。不给就看不了。 */
  steps?(job: string): Promise<RunSteps>;
  /** 玄武自己这台叫什么。 */
  here?: string;
}
/** 看板上的一张卡。正文点开才拿。 */
export interface BoardIssue { reviewState?: "reviewing" | "repairing" | "accepted" | "held"; id: number; todo?: number; imageCount?: number; ref: string; title: string; status: Status; machine: string; /** 项目名；没登记的是目录。 */ project: string; projectId?: number; by: string; agent: string | null; speed: Speed | null; then: Then | null; after: string[]; note: string; job: string | null; /** 活还在跑。 */ running: boolean; at: number }
export type ArchiveStatus = "done" | "cancelled";
export interface ArchivePage { issues: BoardIssue[]; more: boolean }
export interface Board { issues: BoardIssue[]; more?: Record<ArchiveStatus, boolean>; waits?: Array<{ agent: string; name: string }> }
export interface BoardDetail { /** 看板上只摆最近的，单独打开很早以前那张时靠它。 */ issue: BoardIssue; commits: CodeCommit[]; /** 派出去过几次。 */ runs: IssueRun[]; files?: Issue["files"]; body: string; result: string; history: Array<{ at: number; who: string; text: string }> }
interface Move { issues: number[]; to: Status; note?: string; seen?: string; basis?: string; retryOnPhone?: boolean; from?: "triage" }

/** 做完这么久没人验，就放到“等你”，别堵着后面的。 */
const UNCHECKED = 30 * MINUTE;
/** 隔多久看一眼主人自己在不在那个项目里、轮没轮到下一个。 */
const LOOK = 15_000;
const SELF = "玄武";
const SHIP: Record<Then, string> = { push: "做完推送", deploy: "做完上线" };
/** 卡片上的一句：正文去掉小标题，压成一行。 */
const gist = (body: string) => clip(body.replace(/^#+ .*$/gm, "").replace(/\s+/g, " ").trim(), 160);
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;

/** issue：谁都能提，只有主人能开始。排队、派活归这里，干活的是代码插件，验收是玄武。见 plugins-and-issues.md。 */
export function issuesPackage(o: IssuesOptions): Package & { contracts?: IssuesOptions["contracts"]; finished(from: number, to: number): Issue[]; forUsage(id: number): { title: string; project: string } | undefined } {
  const here = o.here ?? "本机";
  const book = new Book(o.dir, o.now, o.home, () => o.projects?.());
  let host: Host | undefined, nextLook = 0;
  const sync = () => book.chat.sync(host);
  const root = integrationRoot.bind(null, here, o.home);
  const translate = () => host?.translate?.() ?? chinese;
  /** 现在开始的话，在哪台的哪个目录做。定不下来就抛 Refused。 */
  const spot = (one: Issue): { machine: string; project: string } => { const projects = o.projects?.(); return one.bind && !one.pin && projects ? projects.place(one.bind) : { machine: one.machine, project: one.project }; };
  const seen = (one: Issue): { machine: string; project: string } => {
    const name = one.bind ? o.projects?.()?.get(one.bind).name : o.projects?.()?.at(one.machine, one.project)?.name;
    let at = { machine: one.machine, project: one.project };
    if (["triage", "queued", "needs_user"].includes(one.status) && !resuming(one)) try { at = spot(one); } catch { /* 还没定在哪做 */ }
    return { machine: at.machine, project: name ?? at.project };
  };
  const place = (one: Issue) => { const { machine, project } = seen(one); return `${project}${machine === here ? "" : `（${machine}）`}`; };
  const line = (one: Issue, t = chinese) => `${refOf(one.id)} ${one.title}｜${place(one)}${one.files.length ? "｜" + t("{0} 张图片", one.files.length) : ""}${one.then ? "｜" + fixed(t, SHIP[one.then]) : ""}`;
  const jobOf = (one: Issue): JobState | undefined => one.job ? host?.job(one.job) : undefined;
  const resuming = (one: Issue) => one.status === "queued" && jobOf(one)?.state === "deferred";
  const running = (one: Issue) => one.status === "doing" && !one.checking && jobOf(one)?.state === "running";
  const currentReason = (one: Issue): string => one.status === "queued" ? one.waiting || one.note : one.status !== "doing" ? one.note
    : one.checking ? jobOf(one)?.ok === false ? "没做成，等玄武定" : "做完了，等玄武验"
    : running(one) ? jobOf(one)?.progress || one.note : one.note;
  const hint = (one: Issue, max = Infinity) => { const why = reviewNote(reviewState(one, host), currentReason(one)); return why ? `：${clip(why, max)}` : ""; };
  // 交代单留全文给验收和新对话。执行机知道能不能接上原对话，再决定是否只发补充。
  const task = (one: Issue) => ({
    task: `${refOf(one.id)} ${one.title}\n\n${one.body}${one.note ? `\n\n这一次要补的，或者主人另外说的：\n${one.note}` : ""}`,
    issueRev: one.rev, issueNote: one.note,
  });
  /** 用旧版提示和校验，只给模型原始标题、正文和项目名。失败就留下默认的 Issue #编号。 */
  async function issueTitle(one: Issue, signal: AbortSignal): Promise<string | null> {
    const brain = o.brain?.();
    if (!brain || signal.aborted || brain.quotaPaused?.()) return null;
    const context: SessionTitleContext = {
      language: "zh-CN", timeZone: null, titleDate: null, titlePrefix: `#${one.id}`, currentTitle: refOf(one.id),
      projectName: basename(seen(one).project), conversationContent: `${one.title}\n\n${one.body}`.slice(0, 12_000),
    };
    const reply = await brain.runtime.completeSimple(brain.model, {
      systemPrompt: sessionTitleSystemPrompt(context.language), messages: [{ role: "user", content: JSON.stringify(context), timestamp: o.now() }],
    }, { signal, reasoning: "minimal", maxTokens: 1024, maxRetries: 0 });
    if (signal.aborted || reply.stopReason !== "stop") return null;
    return parseSessionTitle(reply.content.filter(part => part.type === "text").map(part => part.text).join(""), context);
  }
  function pictures(ids: unknown) {
    const store = o.attachments?.();
    if (!store || !Array.isArray(ids)) throw new Refused("请重新上传 Issue 图片");
    const files = store.pick(ids);
    if (files.some(file => file.kind !== "image")) throw new Refused("Issue 只支持 PNG、JPEG、GIF 或 WebP 图片");
    return { store, files };
  }
  // 等到真的能派活才取原件。给执行者的文件名只用编号和实际类型，避免同名截图相互覆盖。
  function handImages(one: Issue): string[] {
    const { store, files } = pictures(one.files.map(file => file.id));
    return store.hand(files.map((file, i) => ({ ...file, name: `issue-${one.id}-${i + 1}.${file.mime.slice(6)}` }))).map(file => file.path!);
  }
  const argsOf = (one: Issue, at: { machine: string; project: string }) => ({
    ...task(one), issueId: one.id, issueTitle: (signal: AbortSignal) => issueTitle(one, signal),
    ...(one.files.length ? { issueImages: () => handImages(one) } : {}),
    // 明确图片要送到看板确认的那台，避免助手名里的 @电脑 改变去向。
    project: at.project, ...(at.machine === here && !one.files.length ? {} : { machine: at.machine }), ...(one.agent ? { agent: one.agent } : {}), ...(one.speed ? { speed: one.speed } : {}), ...(one.then ? { then: one.then } : {}),
    // 开过工的才接得上；换了地方的接不上。
    ...(one.job && !book.chat.owns(one) && at.machine === one.machine && at.project === one.project
      ? host?.changeJob(one.job) ? { resumeIssueJob: one.job } : jobOf(one)?.progress || resuming(one) ? { continue: one.job } : {} : {}),
  });
  function blocked(one: Issue, at: { machine: string; project: string }): string | undefined {
    const before = one.after.map(id => book.find(id)).filter(it => it?.status !== "done");
    const gone = before.filter(it => !it || it.status === "cancelled"), names = (list: typeof before) => list.map(it => it ? refOf(it.id) : "删掉的那个").join("、");
    if (gone.length) return `依赖的 ${names(gone)} 取消了，看看它还要不要做`;
    if (before.length) return `等 ${names(before)} 完成`;
    const other = book.where("status='doing' and machine=? and project=?", at.machine, at.project)[0];
    if (other) return `同一个项目里 ${refOf(other.id)} 还在做`;
    const own = o.own(at.machine, at.project);
    if (own) return `你自己的 ${own.who} 正在那里干活（${own.title}），等它停下`;
    return host!.lacks("code", argsOf(one, at)) ?? (o.room ? o.room(at.machine) : packed(at.machine)) ?? book.integrations.blocked(one, host!, at, root(at));
  }
  function packed(machine: string): string | undefined {
    const count = book.where("status='doing' and machine=?", machine).filter(running).length;
    return count >= (o.most?.(machine) ?? MOST) ? `${machine} 上已经有${several(count)}个代码活在跑，等一个做完` : undefined;
  }
  /** 和代码插件同一顺序：点名、上次的对话、项目设置、执行机默认。 */
  function agentOf(one: Issue, at: { machine: string; project: string }): string {
    const named = one.agent?.replace(/^@/, "").split("@")[0].trim();
    const last = one.job && at.machine === one.machine && at.project === one.project && one.assigned;
    return (named || last || o.projects?.()?.how(at.machine, at.project)?.agent || host!.defaultAgent(at.machine) || "codex").toLowerCase();
  }
  function pump(): void {
    if (!host) return;
    sync();
    const waits = new Map(book.waits().map(wait => [wait.agent, wait]));
    for (const wait of waits.values()) {
      if (wait.until > o.now()) nextLook = Math.min(nextLook, wait.until);
      if (wait.probe && host.job(wait.probe)?.state !== "running") {
        wait.probe = null;
        book.wait(wait);
      }
    }
    for (const one of book.where("status='queued' order by queued_at, id")) {
      let at = { machine: one.machine, project: one.project }, why: string | undefined;
      let agent: string | undefined, wait: Wait | undefined;
      try {
        if (!resuming(one)) at = spot(one);
        agent = agentOf(one, at);
        wait = waits.get(agent);
        why = wait && (wait.probe || wait.until > o.now()) ? waiting(wait, o.now()) : blocked(one, at);
      } catch (error) { if (!(error instanceof Refused)) throw error; why = error.message; }
      if (!why && agent) try {
        const { task, ...args } = argsOf(one, at);
        // 开工时才有活号。即使执行器同步要名字，也等 start 返回再记账。
        const job = host.start("code", task, { ...args, issueTitle: (signal: AbortSignal) => Promise.resolve().then(() =>
          usageFrom.run({ source: "title", job, issueId: one.id }, () => args.issueTitle(signal))) }, one.act ?? "");
        const change = host.changeJob(job);
        book.tx(() => {
          book.set(one.id, { ...at, assigned: agent, status: "doing", job, checking: null, waiting: "", result: "", deliveryId: change?.deliveryId ?? null, deliveryVersion: 0 });
          if (wait) { wait.probe = job; book.wait(wait); }
          book.log(one.id, "程序", `派出去了，${job}`);
        });
        continue;
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
        if (!(error instanceof Busy)) { stuck(one, `派不出去：${why}`); continue; }
      }
      if (why && why !== one.waiting) book.set(one.id, { waiting: why, ...(!one.job && wait ? { assigned: agent } : {}) });
    }
    host.changed();
  }

  /** 原来的排队时间、开工凭据、补充和活号全留着，下次从同一段对话接。 */
  function defer(one: Issue, job: JobState): boolean {
    if (job.state !== "failed" || one.then) return false;
    // 老执行机只带回文字，只读开头的报错，不搜索后面的回答和 git 记录。
    const problem = job.failure?.problem ?? job.result.replace(/^[^\n]+ 说：\n/, "").split("\n", 1)[0];
    const now = o.now(), limit = quota(problem, now);
    if (!limit) return false;
    const agent = job.failure?.agent ?? one.assigned ?? agentOf(one, one);
    const old = book.waits().find(w => w.agent === agent);
    // 并发的另一单也撞上了限额，不能用猜的半小时覆盖已经知道的时间。
    const at = limit.at ?? (old?.known && old.until > now ? old.until : undefined);
    const wait = { agent, until: at ?? now + 30 * MINUTE, known: at ? 1 : 0, probe: null };
    const text = waiting(wait, now);
    book.tx(() => {
      book.wait(wait);
      book.set(one.id, { status: "queued", assigned: agent, checking: null, waiting: text });
      book.log(one.id, "程序", `${job.ref} 退回排队，${text}`);
    });
    if (!old) host!.announce(translate()("{0}。排队的活会自动接着做，也可以在看板上点“现在再试”。", waiting(wait, now, translate())));
    return true;
  }
  function stuck(one: Issue, why: string, result?: string): void {
    book.set(one.id, { status: "needs_user", note: why, waiting: "", checking: null, queued: null, ...(result === undefined ? {} : { result: clip(result, 8000) }) });
    book.log(one.id, "程序", `放到“等你”：${why}`);
    if (result !== undefined) return; // 活的回信会送达，不再让玄武自己重新排队
    host!.tell(`${line(one)}\n${why}\n已经放到“等你”。你弄得好就弄好再挪回排队，要主人拿主意就告诉他`);
  }
  const paused = () => host!.quotaPaused() || o.brain?.().quotaPaused?.();
  /** 活结束了。主人叫停的退回待定，别的等玄武验。 */
  function over(one: Issue, job: JobState | undefined): void {
    if (job) book.tried(job.ref);
    if (job?.state === "stopped") {
      book.set(one.id, { status: "triage", note: "做到一半叫停了，再开始会接着做", checking: null });
      book.log(one.id, "程序", `${one.job} 被叫停，退回待定`);
    } else if (one.then && !job?.ok) {
      stuck(one, "先核对上一次有没有发出去，没确认前不要重发", job?.result ?? "");
    } else {
      book.set(one.id, { checking: paused() ? -1 : o.now(), result: clip(job?.result ?? "这个活的记录找不到了", 8000) });
      book.log(one.id, "程序", `${one.job} ${job?.ok ? "做完了" : "没做成"}`);
    }
  }
  /** 玄武建的，主人自己在同一个地方开工了：让它对一下是不是同一件。 */
  function watchOwn(): void {
    const projects = o.projects?.();
    // 项目在几台上都有的，每一处都看：他在另一台上开工，多半也是同一件。
    const places = new Map<string, { at: { machine: string; project: string }; list: Issue[] }>();
    for (const one of book.where("made_by=? and status in ('triage','queued','needs_user')", SELF)) {
      if (book.chat.owns(one)) continue;
      const spots = one.bind && projects ? projects.get(one.bind).places.map(row => ({ machine: row.machine, project: row.path })) : [{ machine: one.machine, project: one.project }];
      for (const at of spots) { const key = `${at.machine}:${at.project}`, had = places.get(key); if (had) had.list.push(one); else places.set(key, { at, list: [one] }); }
    }
    for (const [key, { at, list }] of places) {
      const own = o.own(at.machine, at.project);
      if (own) host!.tell(`主人自己的 ${own.who} 正在 ${at.project}${at.machine === here ? "" : `（${at.machine}）`} 里干活：${own.title}\n你给这个项目建的、还没做的：\n${list.map(one => `- ${line(one)}（${STATUS[one.status]}）`).join("\n")}\n用 look_sessions 核对。主人接手的跟进结果，不要取消或重复派。无关的不用说。`, `own:${own.id}:${key}`);
    }
  }

  const pick = (args: { issues: unknown[] }) => { sync(); return args.issues.map(one => book.get(idOf(one))); };
  // 已发出的确认卡也要能比对版本，内部标记不跟显示名走。
  const versions = (list: Issue[]) => list.map(one => `I${one.id}@${one.rev}`).join(" ");
  const basis = (list: Issue[]) => list.map(one => `${one.status}:${one.updated}`).join(" ");
  function wrong({ issues, to, note, from }: Move): string | undefined {
    if (!(to in STATUS)) return `没有 ${to} 这个状态`;
    if (to === "doing") return "“在做”是程序派活时才有的。要开始就挪到 queued";
    if (to === "done" && !note?.trim()) return "挪到完成要在 note 里写怎么验的：跑了什么、看过什么";
    for (const one of pick({ issues })) {
      const it = `${refOf(one.id)} `;
      if (from && one.status !== from) return `${it}已不在待定，这批没有挪，请重新选`;
      if (one.status === to) return `${it}已经是“${STATUS[to]}”了，去掉它再来`;
      if (to === "queued" && (one.status === "done" || one.status === "cancelled")) return `${it}是“${STATUS[one.status]}”，要重新做先挪回待定`;
      if ((to === "queued" || to === "done") && ["reviewing", "repairing"].includes(reviewState(one, host) ?? "")) return `${it}还在补做或复核，等原结果回来再决定`;
      if (to === "queued" && book.chat.active(one.id)) return `${it}还在处理或等验收，不要再派一遍`;
      if (running(one) && to !== "cancelled" && to !== "triage") return `${it}的活 ${one.job} 还在跑。等它做完，或者先挪到取消、待定，活会停下`;
      if (to === "queued") try { spot(one); } catch (error) { if (!(error instanceof Refused)) throw error; return `${it}还开始不了：${error.message}`; }
      if (to === "queued" && one.status === "doing" && !note?.trim()) return `${it}做过一遍了，再做要在 note 里写要补什么`;
    }
    return undefined;
  }
  function levelOf(args: Move): Level {
    let list: Issue[];
    try { list = pick(args); } catch { return "look"; } // 编号不对的，下一步就退回去
    // 上次可能已经发出去了，补做不能沿用上次的推送或上线许可。
    if (args.to === "queued") return list.some(one => one.then) ? "irreversible" : "change";
    return list.some(one => one.status === "queued" || running(one)) ? "change" : "look";
  }
  async function move(args: Move, act: string): Promise<Receipt> {
    const list = pick(args), { to, note = "" } = args, who = act ? "主人" : SELF;
    if (args.seen && args.seen !== versions(list)) return { ok: false, text: "这中间有的 issue 内容被改过，没有开始。看看现在写的是什么，还要做就重新交" };
    if (args.basis && args.basis !== basis(list)) return { ok: false, text: "看板已经变了，这次没有排队" };
    const why = wrong(args);
    if (why) return { ok: false, text: why };
    if (to === "done") try { for (const one of list) if (one.job) host!.finishChangeIssue(one.job, act); }
    catch (error) { if (error instanceof Refused) return { ok: false, text: error.message }; throw error; }
    const stops: Issue[] = [];
    book.tx(() => {
      let tail = to === "queued" ? book.queueTail() : 0;
      for (const one of list) {
        book.chat.detach(one.id);
        if (running(one) || to !== "done" && one.job && host!.changeJob(one.job)) stops.push(one);
        book.set(one.id, to === "queued" ? { status: to, note, waiting: "", act, nodded: one.rev, checking: null, queued: one.status === "doing" ? 0 : tail++ } : { status: to, note, waiting: "", checking: null, queued: null });
        book.log(one.id, who, `${STATUS[one.status]} → ${STATUS[to]}${note ? `：${note}` : ""}`);
      }
    });
    if (to === "triage" || to === "cancelled") {
      host!.cancelPending("move_issue", old => old.to === "queued" && Array.isArray(old.issues) && old.issues.some(id => list.some(one => one.id === id)));
    }
    const stopped = await Promise.all(stops.map(async one => {
      const result = await host!.stop(one.job!);
      if (!result.confirmed) {
        const current = book.get(one.id);
        if (current.job === one.job && current.status === to) book.set(one.id, { note: result.text });
        book.log(one.id, "程序", result.text);
      }
      return result;
    }));
    pump();
    const uncertain = stopped.filter(result => !result.confirmed);
    if (uncertain.length) return { ok: false, text: uncertain.map(result => result.text).join("；") };
    const after = list.map(({ id }) => book.get(id));
    return { ok: true, silent: true, text: [...after.map(one => `${refOf(one.id)} ${STATUS[one.status]}${hint(one)}`), ...stopped.map(result => result.text)].join("\n") };
  }
  const projectId = (bind: number | null) => bind && o.projects?.()?.get(bind).id || bind;
  const card = (one: Issue): BoardIssue => {
    const state = reviewState(one, host);
    return { reviewState: state,
      ...(one.todo && book.chat.owns(one) ? { todo: one.todo } : {}),
      id: one.id, ref: refOf(one.id), ...(one.files.length ? { imageCount: one.files.length } : {}), title: one.title, status: one.status, ...seen(one), projectId: projectId(one.bind) ?? undefined, by: one.by, agent: one.agent, speed: one.speed, then: one.then, after: one.after.map(refOf), note: clip(ownerReason(one, reviewNote(state, currentReason(one)), translate(), () => book.waits(), o.now()), 200), job: one.job, running: running(one), at: one.updated,
    };
  };
  const archive = (status: ArchiveStatus, params?: URLSearchParams): ArchivePage => {
    const { rows, more } = archived(book, status, id => o.projects?.()?.bindings(id), params);
    return { issues: rows.map(card), more };
  };
  function board(): Board {
    sync();
    const done = archive("done"), cancelled = archive("cancelled");
    const live = book.where("status not in ('done','cancelled') order by case when status='queued' then queued_at end, id");
    return {
      waits: book.waits().filter(wait => !wait.probe && wait.until > o.now() && book.where("status='queued' and assigned=? limit 1", wait.agent).length).map(({ agent }) => ({ agent, name: nameOf(agent) })),
      issues: [...live.map(card), ...done.issues, ...cancelled.issues],
      more: { done: done.more, cancelled: cancelled.more },
    };
  }
  const detail = (one: Issue): BoardDetail => ({ issue: card(one), ...detailOf(one, book.history(one.id), job => host?.job(job), host) });
  async function byHand(issues: unknown[], to: Status, device?: PhoneDevice, from?: unknown, said?: string) {
    const list = pick({ issues }).sort((a, b) => a.id - b.id);
    const note = said || manualNote(list, to, host);
    await host!.byHand("move_issue", { issues: list.map(one => one.id), to, ...(device && to === "queued" && list.some(one => one.status === "doing" && one.then === "push") ? { retryOnPhone: true } : {}), ...(from === "triage" ? { from: "triage" } : {}), ...(note ? { note } : {}) }, `把 ${list.map(one => refOf(one.id)).join("、")} 挪到“${STATUS[to] ?? to}”`, device);
  }
  const orderText = ({ issue, target, side }: { issue: number; target: number; side: string }, t = chinese) => t("把 {0} 排到 {1} {2}", refOf(issue), refOf(target), t(side === "before" ? "前面" : "后面"));

  function full(one: Issue): string {
    const { result, history } = detail(one);
    return [line(one), `${STATUS[one.status]}${hint(one)}｜${one.by} 建的${one.session ? `，会话 ${one.session}` : ""}｜第 ${one.rev} 版${one.after.length ? `｜依赖 ${one.after.map(refOf).join("、")}` : ""}${one.agent ? `｜点名 ${one.agent}` : ""}${one.speed ? `｜速度 ${one.speed}` : ""}`,
      "", one.body, "", "来龙去脉：", ...history.map(row => `- ${stamp(row.at)} ${row.who}：${row.text}`), ...(result ? ["", `最近一次的结果（${one.job}）：`, clip(result, 3000)] : [])].join("\n");
  }
  function lines(status?: string, project?: string): string {
    if (status && !(status in STATUS)) throw new Refused(`没有 ${status} 这个状态`);
    const list = (status ? book.where("status=? order by id desc limit 100", status) : book.live()).filter(one => !project || one.project.includes(project.replace(/\/+$/, "")) || seen(one).project.toLowerCase() === project.trim().toLowerCase());
    return list.map(one => `${line(one)}｜${STATUS[one.status]}${hint(one, 120)}${one.after.length ? `｜依赖 ${one.after.map(refOf).join("、")}` : ""}`).join("\n") || "没有";
  }
  const display = (value: string) => { try { return refOf(idOf(value)); } catch { return value; } };
  const S = (description: string) => Type.String({ description });
  const O = (description: string) => Type.Optional(S(description));
  return {
    id: "issues", contracts: o.contracts ?? book.integrations,
    concludeIssues: list => conclude(book, list),
    peekIssue: id => book.find(id),
    chatProjection: (id, delivery, version, job, node) => book.chat.matches(id, delivery, version, job, node),
    reportIssue: ref => { sync(); return typeof ref === "number" ? book.find(ref) : book.byJob(ref); },
    subjectIssues: () => { sync(); return book.live().map(one => ({ ...one, note: one.waiting || one.note, bind: projectId(one.bind) })); },
    changeIssueCurrent: (target, retry) => book.isCurrent(target, retry),
    changeIssueMaterials(id, job) {
      const one = book.get(id);
      return { issueTitle: signal => usageFrom.run({ source: "title", job, issueId: id }, () => issueTitle(one, signal)),
        ...(one.files.length ? { issueImages: () => handImages(one) } : {}) };
    },
    bindIssueRepair: target => book.bindRepair(target),
    forUsage(id) { const one = book.find(id); return one && { title: one.title, project: seen(one).project }; },
    finished: (from, to) => book.where("status='done' and updated_at>=? and updated_at<?", from, to).filter(one => !book.chat.owns(one)).map(one => ({ ...one, ...seen(one) })),
    skills: [packaged ? join(dirname(process.execPath), "skills/issue-loop") : join(import.meta.dir, "issue-loop")],
    open: given => { host = given; nextLook = 0; sync(); book.recoverOffline(given); },
    close: () => { host = undefined; },
    tick() {
      if (!host) return;
      sync();
      const now = o.now();
      const limited = paused();
      for (const one of book.where("status='doing' or (status='needs_user' and delivery_id is not null)")) {
        if (book.chat.owns(one)) continue;
        const managed = one.job && host.changeJob(one.job);
        if (managed) { book.syncDelivery(one, managed); continue; }
        if (one.status === "needs_user") continue;
        const job = jobOf(one);
        if (!one.checking && job?.state !== "running") {
          if (!job || !defer(one, job)) over(one, job);
        }
        // -1 表示主脑没额度，恢复后再给它半小时验。重启也不能抢在读信之前判超时。
        else if (one.checking && limited) {
          if (one.checking !== -1) book.set(one.id, { checking: -1 });
        } else if (one.checking === -1) book.set(one.id, { checking: now });
        else if (one.checking && now - one.checking > UNCHECKED) stuck(one, `${job?.ok ? "做完" : "没做成"}半小时了，还没人验`);
      }
      if (now < nextLook) return;
      nextLook = now + LOOK;
      watchOwn();
      pump();
    },
    ended(job) {
      const [one] = book.where("job=? and status='doing' and checking_at is null", job.ref);
      if (!one) return undefined;
      queueMicrotask(pump); // 等这个活的账记完，再派下一个
      if (job.failure?.stalled) {
        book.tried(job.ref);
        stuck(one, job.failure.problem, job.result);
        return `${refOf(one.id)} 已放到“等你”，不要自动重新排队`;
      }
      if (defer(one, job)) return { deferred: true };
      over(one, job);
      return `这是 ${refOf(one.id)} 的活。${job.ok ? "先用 use_skill 看 issue-loop 的“做完了”，逐条验收，该派复查的等回信再定" : "没做成，看看卡在哪"}：过了，move_issue 挪到 done，note 写怎么验的；漏了或者能再试，挪回 queued，note 写要补什么；要主人拿主意，挪到 needs_user，note 写要他定什么。验收和汇报分开，按眼前情况决定要不要说`;
    },
    changeEnded(job) {
      const [one] = book.where("job=? and status='doing'", job.ref);
      if (one && defer(one, job)) return true;
      book.tried(job.ref); // 没卡在额度上，这家能用，后面的照常派
      queueMicrotask(pump);
      return false;
    },
    halt(todo) {
      const list = book.where("status='queued'").filter(one => todo === undefined || one.todo === todo);
      for (const one of list) { book.set(one.id, { status: "triage", note: "主人叫停，退回待定", waiting: "", queued: null }); book.log(one.id, "主人", "叫停，退回待定"); }
      return list.length ? translate()("排队的 {0} 退回待定", list.map(one => refOf(one.id)).join(translate()("、"))) : undefined;
    },
    now() {
      sync();
      const rows = book.where("status in ('doing','needs_user','queued') order by case status when 'doing' then 0 when 'needs_user' then 1 else 2 end, queued_at, id");
      const triage = Map.groupBy(book.where("status='triage'"), place);
      return { label: "issue 看板（全的用 look_issues 看）", rows: [
        ...rows.slice(0, 6).map(one => `${line(one)}｜${STATUS[one.status]}${one.job && one.status === "doing" ? ` ${one.job}` : ""}${hint(one, 80)}`), ...(rows.length > 6 ? [`还有 ${rows.length - 6} 个在排队`] : []),
        ...(triage.size ? [`待定 ${book.count("triage")} 个，没开始：${[...triage].slice(0, 5).map(([where, list]) => `${where} ${list.length} 个`).join("，")}`] : []),
      ] };
    },
    phone: issuePhone(board, id => { sync(); return book.get(id); }, card, detail, byHand),
    page: {
      name: "看板",
      view: board,
      show: item => {
        sync();
        if (/^(?:contract|integration)\?/.test(item)) {
          const one = book.get(idOf(new URLSearchParams(item.split("?")[1]).get("issue")));
          return item.startsWith("contract?") ? book.integrations.contract(one, host!) : book.integrations.snapshot(one, host!, spot(one));
        }
        if (item.startsWith("run?")) return stepsOf(new URLSearchParams(item.slice(4)), book, o.steps, host);
        if (item.startsWith("archive?")) {
          const params = new URLSearchParams(item.slice(8)), status = params.get("status");
          if (status !== "done" && status !== "cancelled") throw new Refused("只能翻完成或取消的记录");
          return archive(status, params);
        }
        return detail(book.get(idOf(item)));
      },
      async press(body) {
        if (body.act === "integration" || body.act === "contract")
          return void await host!.byHand("accept_issue_handoff", { ...body, issue: idOf(body.issue) }, "核对本次交接");
        if (body.act === "reorder") {
          if (body.side !== "before" && body.side !== "after") throw new Refused("请拖到另一张卡的前面或后面");
          const args = { issue: idOf(body.issue), target: idOf(body.target), side: body.side };
          await host!.byHand("reorder_issue", args, orderText(args));
          return;
        }
        if (body.act === "retry" && typeof body.agent === "string") {
          await host!.byHand("retry_issue_quota", { agent: body.agent }, "再试一次代码 AI 的额度");
          return;
        }
        if (body.act === "create") {
          const { files, ...input } = body;
          const draft = manualDraft(input, here);
          const ids = files === undefined ? [] : pictures(files).files.map(file => file.id);
          const ref = await host!.byHand("create_issue_by_hand", { ...draft, ...(ids.length ? { files: ids } : {}) }, `新建 Issue：${draft.title}`);
          const created = idOf(ref);
          if (body.queue === true) {
            // 建单和开工各记一次。排不了队时告诉主人已建好，别让他再提交一遍。
            try {
              await host!.byHand("move_issue", { issues: [created], to: "queued" }, `把 ${ref} 挪到“排队”`);
            } catch (error) {
              return { created, warning: `${ref} 已创建，未能排队。${error instanceof Refused ? error.message : "请查看看板"}` };
            }
          }
          return { created };
        }
        if (body.act !== "move" || !Array.isArray(body.issues) || !body.issues.length || body.issues.length > 200) throw new Refused("看板上没有这种事");
        await byHand(body.issues, String(body.to) as Status, undefined, body.from, typeof body.note === "string" ? body.note.trim().slice(0, 2000) : undefined);
      },
    },
    outside(body, from) {
      sync();
      const text = (key: string, max = 200) => { const value = body[key]; if (value === undefined || value === null) return undefined; if (typeof value !== "string" || value.length > max) throw new Refused(`${key} 没写对`); return value; };
      const draftOf = (raw: unknown): Omit<Draft, "after"> & { key?: string; after?: unknown[] } => {
        const given = raw as Record<string, unknown>, known = ["key", "title", "body", "project", "machine", "agent", "then", "after"];
        if (!given || typeof given !== "object") throw new Refused("issue 要写成一个对象");
        for (const [key, value] of Object.entries(given)) {
          if (!known.includes(key)) throw new Refused(`不认识 ${key}。能写的有 ${known.join("、")}；开始不开始由主人定`);
          if (key === "after" ? !Array.isArray(value) : value !== null && typeof value !== "string") throw new Refused(`${key} 没写对`);
        }
        return given;
      };
      const by = text("by", 20)?.trim() || "命令行";
      if ([SELF, "主人", "程序"].includes(by)) throw new Refused("by 写你自己，例如 Codex");
      if (body.act === "list") return { text: lines(text("status"), text("project", 1000)) };
      if (body.act === "show") return { text: full(book.get(idOf(body.issue))) };
      if (body.act === "create") {
        if (!Array.isArray(body.issues)) throw new Refused("issues 要写成一个列表");
        const issues = book.create(body.issues.map(draftOf), { by, machine: from, session: text("session") });
        host?.changed();
        return { issues, text: `建好了，都在待定：\n${issues.map(one => line(one)).join("\n")}\n主人在看板上拖到排队，或者跟玄武说做哪几个，才会开始` };
      }
      if (body.act === "edit") {
        const { act: _act, issue, by: _by, session: _session, ...rest } = body, { key: _key, after, ...draft } = draftOf(rest);
        const one = book.get(idOf(issue));
        if (one.status !== "triage") throw new Refused(`${refOf(one.id)} 已经是“${STATUS[one.status]}”了，只能改待定的`);
        const issues = [book.edit(one.id, { ...draft, ...(after ? { after: after.map(idOf) } : {}) }, by)];
        host?.changed();
        return { issues, text: `改好了：${line(issues[0])}` };
      }
      throw new Refused("只能 list、show、create、edit。开始、取消都由主人定");
    },
    actions: [
      book.integrations.action(() => host!, spot, root, pump),
      { name: "reorder_issue", level: "change", waits: true, repeats: true, ownerNowOnly: true, offered: () => false,
        description: "主人在看板上调整排队顺序", params: Type.Object({ issue: Type.Number(), target: Type.Number(), side: Type.String() }),
        preview: orderText,
        async run(args) {
          if (!book.reorder(args.issue, args.target, args.side)) return { ok: false, text: "排队的卡变了，请重新拖一次" };
          pump();
          return { ok: true, silent: true, text: orderText(args) };
        } },
      { name: "retry_issue_quota", level: "change", waits: true, repeats: true, ownerNowOnly: true, offered: () => false,
        description: "主人在看板上点了现在再试", params: Type.Object({ agent: Type.String() }),
        preview: (args, t = chinese) => t("现在再试 {0}", nameOf(args.agent)),
        async run({ agent }) {
          const wait = book.waits().find(w => w.agent === agent && !w.probe);
          if (!wait) return { ok: false, text: "已经在试了，或者额度已经恢复" };
          book.wait({ ...wait, until: o.now() });
          pump();
          return { ok: true, silent: true, text: `现在再试 ${nameOf(agent)}` };
        } },
      { name: "create_issue_by_hand", level: "change", waits: true, repeats: true, ownerNowOnly: true, offered: () => false,
        description: "主人在看板上新建 Issue", params: Type.Object({}),
        preview: (args, t = chinese) => t("新建 Issue：{0}｜{1}", args.title, args.project),
        async run(args) {
          try {
            const { files, ...draft } = args;
            return book.tx(() => {
              const [one] = book.create([draft], { by: "主人", machine: here });
              if (files) {
                const images = pictures(files);
                book.set(one.id, { files: images.files.map(({ id, name }) => ({ id, name })) });
                images.store.keepForIssue(images.files);
              }
              return { ok: true, silent: true, text: refOf(one.id) };
            });
          } catch (error) { if (error instanceof Refused) return { ok: false, text: error.message }; throw error; }
        } },
      { name: "look_issues", level: "look", description: "看 issue 看板。不写 issue 就列没完的；写了就看那一个的全文、来龙去脉和最近的结果。",
        params: Type.Object({ issue: O("看哪一个，例如 Issue #3"), status: Type.Optional(Type.Unsafe<Status>({ type: "string", enum: Object.keys(STATUS), description: "只列哪种：triage 待定，queued 排队，doing 在做，needs_user 等主人，done 完成，cancelled 取消" })), project: O("只列哪个项目的，写项目名，或者目录的一部分") }),
        preview: args => args.issue ? `看 ${display(args.issue)}` : "看 issue 看板",
        run: async args => { try { sync(); return { ok: true, text: args.issue ? full(book.get(idOf(args.issue))) : lines(args.status, args.project) }; } catch (error) { if (error instanceof Refused) return { ok: false, text: error.message }; throw error; } } },
      { name: "save_issue", level: "look", mainOnly: true, own: () => true,
        description: "把一个项目里要做的事建成 issue，或者改一个待定的。建出来停在待定，主人说做才会开始。用在：主人要攒着、要排着做的；一件大事拆成几个；别人提的、你自己看到的，值得做但主人还没说做。主人叫你马上做的一件事，直接用 job_code，获准后会自动出现在看板上，别重复建。建之前先看主人是不是已经在弄了（look_sessions），看有没有一样的。怎么拆、正文怎么写，看技能 issue-loop。",
        params: Type.Object({ id: O("改哪一个，例如 Issue #3；新建就不填"), title: O("一行，写做完以后看得到的结果，新建必填"), project: O("哪个项目，新建必填。写眼前情况里的项目名；没登记的写目录，例如 ~/代码/网站"), machine: O("主人点名要在哪台电脑上做才写，写眼前情况里的名字。写项目名的不写它，就在主人定的那台做；写目录的不写它，就是玄武自己这台"),
          body: O("正文，新建必填，一定要有验收标准。做的人看不到你的对话，要知道的都写进去"), after: Type.Optional(Type.Array(Type.String(), { description: "要等哪几个完成，例如 [\"Issue #3\"]" })), agent: O("主人点名要谁做才写，例如 codex"),
          speed: Type.Optional(Type.Unsafe<Speed | "none">({ type: "string", enum: ["fast", "standard", "none"], description: "主人说这一个要快、用 fast 才写 fast，更费额度，只有 Codex 有；none 是照项目的" })),
          then: Type.Optional(Type.Unsafe<Then | "none">({ type: "string", enum: ["none", "push", "deploy"], description: "做完以后。跟 job_code 的 then 一样，主人或提的人要的才写" })), for_todo: O("属于哪件待办，例如 T3") }),
        preview: (args, t = chinese) => t("{0}：{1}", args.id ? t("改 {0}", display(args.id)) : t("建 issue"), args.title ?? ""), trace: args => args.id ? `改了 ${display(args.id)}` : `建 issue：${args.title ?? ""}`,
        async run({ id, for_todo, then, speed, after, ...rest }) {
          try {
            const draft = { ...rest, ...(speed === undefined ? {} : { speed: speed === "none" ? null : speed }), ...(then === undefined ? {} : { then: then === "none" ? null : then as Then }) }, todo = /^\s*T?\s*(\d+)\s*$/i.exec(for_todo ?? "")?.[1];
            const one = id ? book.edit(idOf(id), { ...draft, ...(after ? { after: after.map(idOf) } : {}) }, SELF) : book.create([{ ...draft, after }], { by: SELF, machine: here, todo: todo ? Number(todo) : undefined })[0];
            host?.changed();
            return { ok: true, text: `${id ? "改好了" : "建好了"}：${line(one)}，在${STATUS[one.status]}` };
          } catch (error) { if (error instanceof Refused) return { ok: false, text: `没${id ? "改" : "建"}：${error.message}` }; throw error; }
        } },
      { name: "move_issue", level: "change", levelOf, repeats: true, waits: true, mainOnly: true, own: () => true,
        description: "挪 issue 的状态，可以一次几个。queued 开始排队，程序会照顺序派给代码 AI，你不用再派。只有主人说做才挪。done 表示已验收，主人接手时核实结果，不重派。needs_user 要主人拿主意。cancelled 仅用于取消，在跑的会停。triage 退回待定。",
        params: Type.Object({ issues: Type.Array(Type.String(), { minItems: 1, maxItems: 200, description: "例如 [\"Issue #3\",\"Issue #5\"]" }), to: Type.Unsafe<Status>({ type: "string", enum: ["triage", "queued", "needs_user", "done", "cancelled"], description: "挪到哪" }), note: O("done 写怎么验的；做过一遍又挪回 queued 的写要补什么；needs_user 写要主人定什么；cancelled 写为什么") }),
        tidy: args => {
          const issues = [...new Set((args.issues as unknown[]).map(idOf))].sort((a, b) => a - b);
          const list = args.to === "queued" ? pick({ issues }) : undefined;
          return { issues, to: args.to, ...(args.from === "triage" ? { from: "triage" } : {}), ...(args.note?.trim() ? { note: args.note.trim() } : {}),
            ...(list ? { seen: versions(list), basis: basis(list) } : {}), ...(args.retryOnPhone === true ? { retryOnPhone: true } : {}) };
        },
        refuse: args => { try { return wrong(args as Move); } catch (error) { return error instanceof Error ? error.message : String(error); } },
        about: args => `${args.to} ${args.issues.join()}`,
        trace: args => `${args.issues.map((one: unknown) => refOf(idOf(one))).join("、")} 挪到${STATUS[args.to as Status]}${args.note ? `：${clip(args.note, 200)}` : ""}`,
        preview: (args, t = chinese) => {
          const list = (args.issues as unknown[]).flatMap(one => book.find(idOf(one)) ?? []), note = args.note ? `\n${args.note}` : "";
          if (args.to !== "queued") return t("{0} 挪到“{1}”{2}", list.map(one => `${refOf(one.id)} ${one.title}`).join(t("、")), fixed(t, STATUS[args.to as Status]), note);
          if (list.length === 1) return t("开始做 {0}{1}\n{2}", line(list[0], t), note, gist(list[0].body));
          const counts = (["push", "deploy"] as const).map(then => {
            const n = list.filter(one => one.then === then).length;
            return n ? t("，{0} 个{1}", n, fixed(t, SHIP[then])) : "";
          });
          return t("开始做 {0} 个 issue{1}{2}\n{3}", list.length, counts.join(""), note, list.map(one => line(one, t)).join("\n"));
        },
        run: (args, act) => move(args as Move, act) },
    ],
  };
}
