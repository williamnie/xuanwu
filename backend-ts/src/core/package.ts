import type { Translate } from "./words.ts";
import type { TObject } from "typebox";
import type { AppCard } from "../app/appContract.ts";
import type { Used } from "./model.ts";
import type { Receipt } from "./journal.ts";
import type { Letter, Mail } from "./inbox.ts";

/** 看、改、发、撤不回。 */
export type Level = "look" | "change" | "send" | "irreversible";

/** 程序自己往流水里记一笔：碰了哪个文件、上了哪个网址、跑了什么命令。只增不改，agent 碰不到。 */
export type Log = (kind: "file" | "web" | "command", status: string, detail: Record<string, unknown>) => void;

export interface Action<A = any> {
  name: string;
  level: Level;
  /** 同一个工具每次轻重不一样的，看这一次的参数定。不写就都按 level。 */
  levelOf?(args: A): Level;
  /** “看”和“改”一样的再做一遍是正常的，例如改完再测一次。 */
  repeats?: boolean;
  /** 能直接做的，当场等到结果，不另外来信。叫停时会收到 signal。 */
  waits?: boolean;
  /** 卡片放了这么多毫秒以后才点的，不照搬，交回给它重新看一眼。例如网页上的按钮，过后可能不是那个了。 */
  staleAfter?: number;
  /** 交上来那一刻，对方那边看到哪儿了。跟 moved 配着用。 */
  mark?(args: A): number | undefined;
  /** 真正动手前再看一眼那边。交上来以后又有新情况，就说出是什么，这次先不做，交回去重新看。没变就不返回。 */
  moved?(args: A, mark: number, managed?: boolean): Promise<string | undefined>;
  /** 看到 mark 那儿以后，主人自己在那边怎么说的。key 认得出是哪一句。用来跟写好没发的比。 */
  answered?(args: A, mark: number): { key: string; at: number; text: string } | undefined;
  /** 这几个参数是命令：长期授权里的 * 不跨过 ; | && 这类连接符。 */
  strict?: string[];
  description: string;
  params: TObject;
  /** 现在有没有地方能做。没有就先不给它看到。 */
  offered?(): boolean;
  /** 工具太多时先不摆出来，搜到了再用。 */
  deferred?: boolean;
  /** 说明或参数变了就跟着变，好重新给它。 */
  stamp?: string;
  /** 子 agent 用不到的，例如装技能。 */
  mainOnly?: boolean;
  /** 只有主人刚说的才直接做，例如给主人的 AI 会话带话。 */
  ownerNowOnly?: boolean;
  /** 每次都要点确认卡，原话和长期授权也不例外。 */
  confirmEach?: boolean;
  /** 只接受实际配对设备点下的按钮。 */
  deviceApproval?: boolean;
  /** 同一个意思只留一种写法，授权和重复都按它比，例如 codex@linux 就是在 linux 上派给 codex。 */
  tidy?(args: A): A;
  /** 参数一看就做不了的，说出原因，当场退回，不拿去问主人。 */
  refuse?(args: A): string | undefined;
  /** 卡片和倒计时上给主人看的几行。 */
  preview(args: A, t?: Translate): string;
  /** 长期授权的卡上，一个参数怎么写主人才看得懂，例如会话编号写成是谁。 */
  show?(key: string, value: string, t?: Translate): string;
  /** 要送到别人眼前的文字，关口拿它比是不是主人的原文、主人看没看过。 */
  words?(args: A): string;
  /** 说的是哪一件，例如哪个项目、哪个订单。同一件事内容变了，旧卡换新卡。 */
  about?(args: A): string;
  /** 用它回这封信时，参数怎么填；不是从它这里来的就不返回。写好的回话由程序照这个做成卡。 */
  replyTo?(mail: Mail, text: string): A | undefined;
  /** 跨回合拟回信前核对原消息和最新对话。来源已对不上就不提供目标。 */
  replyContext?(mail: Mail): { text: string; version: string } | undefined;
  /** 哪个参数是花多少钱，长期授权的额度按它算。 */
  amount?: string;
  /** 只看不改、但也该让主人在流水里看到的，写一句做了什么。 */
  trace?(args: A, t?: Translate): string;
  /** 密钥在这里面，agent 拿不到。抛错表示不知道做成了没有；确定没做成就返回 ok: false。看的动作会收到 signal，回合被打断时要马上停。 */
  run(args: A, id: string, signal?: AbortSignal, log?: Log): Promise<Receipt>;
  /** 这一次的结果里没有外面来的字，例如试跑技能自己的脚本。不写就当有。 */
  own?(args: A): boolean;
  /** 断电后用来查结果。 */
  check?(id: string): Promise<"done" | "not_done" | "unknown">;
}

export const levelOf = (action: Action, args: Record<string, unknown>): Level => action.levelOf?.(args) ?? action.level;

/** 接一个新系统，写一个包就行。收到的信由包核实账号、会话和时间，但不能自称主人。 */
export interface Package {
  allowsSessionPath?(path: string): boolean;
  reviewTarget?(key: string): Promise<import("./packages/delivery/reviewTypes.ts").ReviewTarget | undefined>;
  reviewCommitEvidence?(key: string): Promise<import("./packages/remote/ear.ts").CommitEvidence[]>;
  takeoverSession?(key: string): Promise<import("./followup/takeovers.ts").SessionActivity | undefined>;
  watchSources?(key?: string): import("./followup/watchTypes.ts").WatchSource[];
  createSession?: import("./packages/remote/direct.ts").StartSession;
  sessionEvents?(query: URLSearchParams, signal: AbortSignal, current: () => boolean): Response;
  replySession?(key: string, version: string, text: string, requestId: string, actor: string, current: () => boolean, extras?: import("../app/sessionReplySettings.ts").ReplyExtras): Promise<import("../app/appSessionContract.ts").AppSessionMessage>;
  reviewSessions?(): Promise<Array<{ key: string; title: string; project: string; machine: string }>>;
  changeIssueCurrent?(target: import("./packages/delivery/issueChange.ts").IssueBinding, retry?: boolean): boolean;
  changeIssueMaterials?(id: number, job: string): { issueTitle(signal: AbortSignal): Promise<string | null>; issueImages?: () => string[] };
  bindIssueRepair?(target: { audit?: boolean; id: number; rev: number; act: string; previousJob: string; job: string; deliveryId: string }): boolean;
  /** 看板派的改动，这一趟做完或没做成。额度用完、退回去排队了就返回 true，不另外来信。 */
  changeEnded?(job: JobState): boolean;
  subjectIssues?(): Array<Pick<import("./packages/issues/book.ts").Issue, "id" | "rev" | "status" | "todo" | "job" | "deliveryId" | "title" | "note" | "updated" | "bind">>;
  /** 按看板编号或派活编号取现状，包括归档的单。 */
  /** 进度直读不能同步或唤醒调度。 */
  matterAudience?(source: string, account: string, nativeId: string): "direct" | "group" | "addressed" | undefined;
  matterText?(source: string, account: string, nativeId: string): string | undefined;
  chatProjection?(id: number, delivery: string, version: number, job: number, node: string): boolean;
  peekIssue?(id: number): import("./packages/issues/book.ts").Issue | undefined;
  reportIssue?(ref: number | string): import("./packages/issues/book.ts").Issue | undefined;
  concludeIssues?(list: import("./issueCompletion.ts").Conclusion[]): void;
  id: string;
  receive?(deliver: (letter: Letter & { who: "other" | "ai" | "feed" }) => void): () => void;
  actions: Action[];
  workers?: Worker[];
  /** 每次都摆在它眼前的几行，只写事实。 */
  now?(): { label: string; rows: string[] };
  /** 主人的一句话里点到了它管的东西，例如 @ 了一个项目：补在信上给玄武看的几行。 */
  named?(text: string): string | undefined;
  /** 别人来信时，关于这个人它知道什么，几行就够，只写事实。sender 是核实过的账号，named 看一段字里有没有提到他。 */
  person?(who: { sender: string; named(text: string): boolean }): string[];
  /** 它带的技能，每个写装着 SKILL.md 的目录。接上就有，拔掉就没，主人存过同名的用主人的。 */
  skills?: string[];
  /** 网页上它自己的一页。 */
  page?: Page;
  /** 手机和桌宠上它自己的卡和页面。 */
  phone?: Phone;
  /** 主人的 Codex、Claude 从命令行找它。from 是哪台电脑，按凭据认的。说的都不算主人说的。 */
  outside?(body: Record<string, unknown>, from: string): unknown;
  /** 接上时给它几个把手。 */
  open?(host: Host): void;
  /** 钟走了一格。 */
  tick?(): void;
  /** 一个活结束了。返回的话写在那封结果信上。插件接回排队的活不寄结果信。 */
  ended?(job: JobState): string | { deferred: true } | undefined;
  /** 主人叫停了：全停，或者停一件待办。别再往外派，返回停了什么。 */
  halt?(todo?: number): string | undefined;
  /** 拔掉，或者关机。 */
  close?(): void;
}

/** 插件自己的一页。上面的按钮和拖动算主人亲手做的，要动手的走 Host.byHand 过关口。只给自带的插件开。 */
export interface Page {
  name: string;
  /** 一直摆着的，变了就推给网页，所以别放长的。 */
  view(): unknown;
  /** 点开一个才拿的。 */
  show?(item: string): unknown;
  /** 需要定位新建内容时，页面可以带回编号。 */
  press(body: Record<string, unknown>): Promise<void | Record<string, unknown>>;
}
/** 插件在手机和桌宠上的样子。只有配过对的设备进得来，在上面做的算主人亲手做的。只给自带的插件开。 */
export interface PhoneDevice { id: string; name: string }
export interface Phone {
  /** 现在要摆的卡。变了要叫一声 Host.changed。 */
  cards(time: (at: number) => string): AppCard[];
  /** 主人点了其中一张。返回记进流水的一句。 */
  press(card: AppCard, choice: { decision?: unknown; choice_id?: unknown }): Promise<string>;
  /** App 里它自己那几页要的。带 body 的是在上面做了什么。不是它的地址就不返回。 */
  ask(path: string, body?: Record<string, unknown>, device?: PhoneDevice): Promise<{ value: unknown; /** 记进流水的一句。 */ did?: string } | undefined>;
}
/** 只供结束时判原因，不能把 AI 的回话、提交信息当作报错。 */
export interface WorkerFailure { agent: string; problem: string; stalled?: boolean }
export interface JobState { failure?: WorkerFailure; ref: string; state: string; ok: boolean; progress: string; result: string }
/** 核心给插件的几个把手。 */
export interface Host {
  translate?(): Translate;
  /** 派一个活，返回编号。只能凭一个过了关口、正在做的动作，写它的编号。 */
  start(kind: string, task: string, args: Record<string, unknown>, act: string): string;
  stop(job: string): Promise<{ confirmed: boolean; text: string }>;
  job(job: string): JobState | undefined;
  /** 这种活现在有几个在跑。 */
  running(kind: string): number;
  /** 现在派不了的原因。 */
  lacks(kind: string, args: Record<string, unknown>): string | undefined;
  /** 主人在页面上亲手做的一个动作，跟他当面说的一样过关口。没做成就抛错；撤不回的先倒数，不等它。 */
  byHand(action: string, args: Record<string, unknown>, what: string, device?: PhoneDevice): Promise<string>;
  issueExecutions?(issueId: number, legacy?: string[]): import("./packages/issues/executions.ts").IssueExecution[];
  changeJob(job: string): ReturnType<import("./packages/delivery/changes.ts").Changes["forJob"]>;
  chatChanges?(afterJob: number, active: string[]): import("./packages/issues/chat.ts").ChatChange[];
  finishChangeIssue(job: string, act: string): void;
  /** 插件收回自己还没执行的旧请求。 */
  cancelPending(action: string, matches: (args: Record<string, unknown>) => boolean): void;
  defaultAgent(machine: string): string | undefined;
  quotaPaused(): boolean;
  /** 直接给主人一条系统提示，不需要模型转述。 */
  announce(text: string): void;
  /** 给玄武写封信。同一个 key 只收一次。 */
  tell(text: string, key?: string): void;
  chatPendingFrom?(account: string): number | undefined;
  chatCoverage?(report: import("./perception/chat/coverage.ts").Coverage): boolean;
  contractUpdated?(id: number): void;
  chatEvent?(fact: import("./matters/contracts.ts").ChatFact): boolean;
  observe?(records: import("./followup/watchTypes.ts").WatchRecord[]): void;
  sessionStopped?(key: string): void;
  changed(): void;
}

/** 能派活的地方：子 agent、代码 agent。不能找主人说话。代码 agent 用主人自己的 Codex、Claude，就在他的项目里干；别的关在隔离环境里。 */
export interface Worker {
  name: string;
  /** 只查不改的不用过关口，要改东西的过。 */
  level: "look" | "change";
  /** 这一次交代的比平时重，例如做完还要上线。不写就按 level。 */
  levelOf?(args: Record<string, any>): Level;
  description: string;
  /** 现在有没有地方能做。没有就先不给它看到。 */
  offered?(): boolean;
  /** 交代单以外还要填的，例如哪个项目。 */
  params?: TObject;
  /** 跟动作的一样。 */
  tidy?(args: Record<string, any>): Record<string, any>;
  refuse?(args: Record<string, any>): string | undefined;
  /** 卡片上给主人看的，不写就是交代单。 */
  preview?(args: Record<string, any>, t?: Translate): string;
  /** 做不了就当场抛 Refused，不算派出去过。 */
  start(job: WorkerJob): Running;
  /** 没点名、项目也没指定时会用谁。 */
  defaultAgent?(machine: string): string | undefined;
  /** 上次跑到一半玄武重启了，接着干。接不上就不返回，算断了。有这个的，关机时不叫停。 */
  resume?(job: WorkerJob): Running | undefined;
}
interface WorkerJob { id: string; onUsage?(used: Used): void; task: string; args?: Record<string, unknown>; progress(text: string): void; finish(ok: boolean, result: string, failure?: WorkerFailure): void; /** 还没做完，先说一声。 */ note?(text: string): void; log?: Log;
  change?: import("./packages/delivery/changeTypes.ts").ChangeBinding; effect?: { beforeContinuation(): void | Promise<void> }; observe?(fact: import("./packages/delivery/changeTypes.ts").ChangeObservation): void }
interface Running {
  /** 先断网，再连子进程一起结束；返回还剩几个没退出的进程；停没停说不准的，返回为什么。 */
  stop(): Promise<number | string>;
  /** 玄武要关了，下次开机接着干：先放下，别当成停了。 */
  pause?(): void;
}
