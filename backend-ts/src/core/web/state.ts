import { approvalVersion } from "../app/desktopApproval.ts";
import { toolText } from "../toolPrivacy.ts";
import { fixed, progressText } from "../words.ts";
import { brief } from "../gateRows.ts";
import { ownerError } from "../ownerError.ts";
import type { BackupStatus } from "../backup/daily.ts";
import type { Step } from "./preferences.ts";
import type { SetupView } from "./setup.ts";
import type { ModelView } from "./models.ts";
import type { McpView } from "../packages/mcp.ts";
import { type Line, todayTalk } from "./history.ts";
import type { Core } from "../core.ts";
import { DAY } from "../clock.ts";
import { isCron, repeatText } from "../alarms.ts";
import { usageLine } from "../usage.ts";
import type { Row } from "../db.ts";
import { causeLine, onButtons, saidFor, spokenQuestion } from "../spoken.ts";
import { subjectProjection } from "../subjects.ts";
import { subjectNotices, type SubjectNotice } from "./subjectNotices.ts";
import type { AppSubjectCounts, AppSubjectRow, AppSubjects } from "../../app/appSubjectsContract.ts";

/** 网页看到的全部东西。库里有什么就摆什么，页面自己不记事。 */
export interface State {
  contextStatus?: import("../context/brain.ts").ContextStatus & { work?: "idle" | "queued" | "model" | "tool"; workSince?: number };
  heldInputCount?: number;
  instanceId?: string;
  language?: "zh" | "en";
  followBrowser?: boolean;
  subjectsVersion?: string;
  subjectCounts?: AppSubjectCounts;
  subjectNotices?: SubjectNotice[];
  dismissible?: Record<string, string>;
  subjectResults?: AppSubjects["rows"];
  subjectQuestions?: AppSubjectRow["pending"];
  sessionChoices?: number[];
  timeZone?: string;
  ownerDay?: string;
  /** 真用，还是外面全是编的试用。 */
  real: boolean;
  onboarding?: Step;
  /** 装工具、登录消息账号。试用时没有。 */
  setup?: SetupView;
  backup?: BackupStatus;
  /** 玄武的钟比真钟快多少毫秒。 */
  skew: number;
  forwarding: boolean;
  thinking: { from: string; name: string; tools: number; /** 最近用的工具。 */ doing?: string } | null;
  /** 给主人看的提示，模型恢复了就是空的。 */
  problem: string | null;
  model: string;
  models?: ModelView;
  dailyUsdAlert: number;
  today: string; talkCount: number; talk: Line[];
  /** 最近向主人展示的消息，按时间和编号计未读。 */ chatMarks?: [number, number][];
  todos: Array<{ ref: string; title: string; by: string; who?: "owner" | "agent"; state: string; next: string; nextAt: number | null; known: string; waiting?: boolean; sessionTask?: boolean; takeover?: boolean; watch?: boolean; /** 在等主人回答。 */ asking: boolean; /** next 是玄武当面说过的整句话。 */ spoken?: boolean; /** 最后一次动它。 */ at: number }>;
  jobs: Array<{ ref: string; kind: string; task: string; progress: string; startedAt: number }>;
  waiting: Array<{ ref: string; approvalVersion?: string; kind: "countdown" | "held" | "card" | "later" | "started" | "unclear"; text: string; note: string; cause: string; when: string; seen: boolean; dueAt: number | null; latestAt: number | null; /** 玄武为这个动作跟主人说的话。 */ said?: string }>;
  grants: Array<{ ref: string; approvalVersion?: string; ban: boolean; text: string; state: string; seen: boolean }>;
  /** repeat 是 daily、weekly、monthly，或者已经写成人话的 cron。 */
  alarms: Array<{ ref: string; at: number; text: string; repeat: string | null; paused: boolean }>;
  /** 新的在前。 */
  memory: Array<{ ref: string; kind: "owner" | "fact"; text: string; source: string; at: number }>;
  skills: Array<{ name: string; when: string; steps: string; dir: string; files: string[]; from: string; commit: string; at: number | null; off: boolean; /** 哪个插件带的。 */ plugin: string }>;
  /** 接着的 MCP 服务。密钥只写名字，不带值。试用时没有。 */
  mcp?: McpView[];
  habits: string;
  /** 别人的来信都去了哪，新的在前；care 是主人写的“什么该叫我”。没装分拣就没有。 */
  letters?: { care: string; list: Array<{ id: number; at: number; name: string; from: string; text: string; to: "sorting" | "wake" | "report" | "reported" | "keep"; why: string }> };
  /** 主人电脑上的文件：能看哪里，看过、动过、被拦的，新的在前。试用时没有。 */
  files?: { block: string[]; allow: string[]; seen: Array<{ id: number; at: number; status: string; path: string; why: string; by: string }> };
  /** 这台电脑藏不住凭据，玄武跑的命令读得到。 */
  bare: boolean;
  /** 能点同意的桌宠和手机，空着就是还没配。试用时没有这一项，网页上直接点。 */
  approvers?: string[];
  /** 网页上放权、等着在桌宠或手机上点的。 */
  asks: Array<{ ref: string; approvalVersion?: string; text: string; at?: number }>;
  /** 认过的浏览器，凭据不在这里。 */
  browsers: Array<{ id: string; name: string; at: number }>;
  /** 主人自己的手机、桌宠和干活的电脑。waiting 是码还没人用。 */
  /** 倒计时要在哪个入口露面才开始数：主人刚说话的那个。 */
  spokeIn: string | null;
  devices: Array<{ id: string; name: string; kind: "phone" | "pet" | "node"; online: boolean; waiting: boolean; usedAt: number | null; /** 能收锁屏提醒。 */ push: boolean }>;
  /** 能插能拔的。asks 是接上之前还要主人填什么；state 是现在连没连着。 */
  plugins: Array<{ id: string; name: string; about: string; on: boolean; asks: string | null; state: string }>;
  /** 插件自己的页面，摆什么由它定。 */
  pages: Array<{ id: string; name: string; view: unknown }>;
  journal: Array<{ id: number; at: number; text: string; tone: "" | "ok" | "error" | "faint" }>;
}

export function stateOf(core: Core, { files, ...extra }: Pick<State, "real" | "onboarding" | "setup" | "backup" | "models" | "approvers" | "asks" | "bare" | "browsers" | "mcp" | "skew" | "forwarding" | "problem" | "devices" | "plugins" | "pages" | "spokeIn"> & { files?: { home: string; rules: { block?: string[]; allow?: string[] } } }): State {
  const { store, gate, clock, loop, t } = core;
  const now = clock.now();
  const turn = loop.current;
  const { snapshot: subjects, hiddenCards, dismissible } = subjectProjection(core, extra.asks);
  const visibleQuestions = new Set(subjects.rows.flatMap(row => row.pending.map(p => p.subjectKey)));
  const pendingTodos = subjects.rows.flatMap(row => row.todoId && row.pending.length ? [row.todoId] : []);
  return {
    contextStatus: core.loop.contextStatus(), heldInputCount: store.get("select count(*) n from inbox where state='oversize'")!.n,
    ...extra, asks: extra.asks.map(ask => ({ ...ask, approvalVersion: approvalVersion(core, ask) })), instanceId: core.profileId, language: core.options.language, followBrowser: core.options.followBrowser,
    subjectsVersion: subjects.snapshotVersion, subjectCounts: subjects.counts, subjectResults: subjects.rows.filter(row => row.result).slice(0, 3),
    subjectNotices: subjectNotices(subjects.rows), dismissible,
    subjectQuestions: subjects.rows.flatMap(row => row.pending).filter(one => one.kind === "question" && one.subjectKey.endsWith(":question")),
    sessionChoices: subjects.rows.filter(row => row.pending.some(one => one.subjectKey.endsWith(":pickCommit"))).flatMap(row => row.todoId ? [row.todoId] : []),
    timeZone: core.todos.zone, ownerDay: core.todos.today,
    models: extra.models && {
      ...extra.models,
      chatgpt: { ...extra.models.chatgpt, message: extra.models.chatgpt.message && ownerError(core.language, extra.models.chatgpt.message) },
      search: { ...extra.models.search, problem: extra.models.search.problem && ownerError(core.language, extra.models.search.problem) },
    },
    thinking: turn ? { from: turn.from, name: turn.from === "owner" ? t("主人") : turn.from === "self" ? fixed(t, turn.name) : turn.name, tools: turn.tools, ...(turn.step ? { doing: turn.step } : {}) } : null,
    model: core.options.brain.model.id,
    dailyUsdAlert: core.dailyUsdAlert,
    ...todayTalk(store, now, onButtons(core, hiddenCards)),
    todos: store.all(`select * from todos where id in (select value from json_each(?)) or id in (
      select id from todos where state='open' or updated_at>=?
      order by case state when 'open' then 0 when 'stopped' then 1 else 2 end, updated_at desc limit 60
    ) order by case state when 'open' then 0 when 'stopped' then 1 else 2 end, updated_at desc`, JSON.stringify(pendingTodos), now - 7 * DAY)
      .map(row => ({ ref: `T${row.id}`, title: row.title, by: row.by_name, who: row.who, state: row.state, next: row.next_text ?? "", nextAt: row.next_at, known: row.known,
        waiting: row.next_kind === "wait_for" || row.next_kind === "check_at", sessionTask: !!row.session_task, takeover: !!row.takeover_key, watch: !!row.watch_mode, asking: row.next_kind === "ask_owner" && visibleQuestions.has(`todo:${row.id}:question`), ...(row.next_kind === "ask_owner" && visibleQuestions.has(`todo:${row.id}:question`) && spokenQuestion(core, row.next_text) ? { spoken: true } : {}), at: row.updated_at })),
    jobs: store.all("select * from jobs where state='running' order by id").map(row => ({ ref: `J${row.id}`, kind: row.kind, task: row.task, progress: progressText(t, row.progress), startedAt: row.started_at })),
    waiting: gate.open().filter(row => !hiddenCards.has(`A${row.id}`)).map(row => {
      const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
      const owner = JSON.parse(row.cause) as { from: string; words: string };
      const cause = owner.from === "owner" ? { name: t("主人"), words: owner.words } : causeLine(core, row);
      const said = row.state === "card" ? saidFor(core, row) : undefined;
      const kind = row.state === "waiting" ? "later" : row.state === "counting" ? row.held ? "held" : "countdown" : row.state as "card" | "started" | "unclear";
      return {
        ref: `A${row.id}`, approvalVersion: approvalVersion(core, row), kind, text: gate.preview(row, t), note: gate.ownerNote(row), cause: cause ? cause.words ? t("{0}：{1}", cause.name, cause.words.slice(0, 200)) : cause.name : "", ...(said ? { said } : {}), when: plan.condition ? t("等“{0}”", plan.condition) : "",
        seen: !!row.shown_at, dueAt: row.due_at, latestAt: row.latest_at,
      };
    }),
    grants: gate.grants().filter(row => !hiddenCards.has(`G${row.id}`)).map(row => ({ ref: `G${row.id}`, approvalVersion: approvalVersion(core, row), ban: row.kind === "ban", text: gate.describeGrant(row, t), state: row.state, seen: !!row.shown_at })),
    alarms: core.alarms.waiting().filter(row => !row.from_todo).map(row => ({ ref: `R${row.id}`, at: row.at, text: row.say ?? row.why, repeat: row.repeat && isCron(row.repeat) ? repeatText(row.repeat, core.language) : row.repeat, paused: row.state === "paused" })),
    memory: [...core.memory.list("owner"), ...core.memory.list("fact", 200)].sort((a, b) => b.id - a.id).map(row => ({ ref: `M${row.id}`, kind: row.kind, text: row.text, source: row.source === "主人说的" ? t("主人说的") : row.source, at: row.at })),
    skills: core.skills.list(true).map(({ name, when }) => { const { dir, files, from = "", commit = "", at = null, off = false, plugin = "" } = core.skills.about(name); return { name, when, steps: core.skills.steps(name), dir, files: files.slice(0, 300), from, commit: commit.slice(0, 8), at, off, plugin }; }),
    habits: core.habits().trim(),
    letters: core.sorting.on ? { care: core.memory.care(), list: store.all("select * from inbox where route is not null or state='sorting' order by id desc limit 100")
      .map(row => ({ id: row.id, at: row.said_at, name: row.name, from: row.channel, text: row.body.length > 300 ? `${row.body.slice(0, 300)}…` : row.body, to: row.route ?? "sorting", why: row.why ?? "" })) } : undefined,
    files: files && {
      block: files.rules.block ?? [], allow: files.rules.allow ?? [],
      seen: store.all("select j.*, (select text from journal t where t.kind='turn' and t.turn=j.turn) cause from journal j where j.kind='file' order by j.id desc limit 200").map(row => {
        const detail = JSON.parse(row.text) as { path: string; why?: string; machine?: string };
        return { id: row.id, at: row.at, status: row.status, path: detail.machine ? `${detail.machine}：${detail.path}` : detail.path.replace(files.home, "~"), why: detail.why ?? "", by: String(row.cause ?? "").replace(/^(#\d+\s*)+/, "") };
      }),
    },
    journal: store.all("select * from journal where kind not in ('mark','call','file') and not (kind='command' and status='start') order by id desc limit 120").map(row => {
      const { text, tone } = journalLine(core, row);
      return { id: row.id, at: row.at, text: toolText("", text), tone };
    }),
  };
}

function journalLine(core: Core, row: Row): Pick<State["journal"][number], "text" | "tone"> {
  const { t } = core;
  const what = (action = core.gate.row(row.action)) => `A${row.action} ${core.gate.preview(action, t)}`;
  switch (row.kind) {
    case "turn": return { text: t("开始看 {0}", row.text.replace(/^(#\d+(?: #\d+)*) 主人$/, "$1 " + t("主人"))), tone: "faint" };
    case "model_error": return { text: t("模型出错：{0}", row.text), tone: "error" };
    case "start": return { text: t("动手：{0}{1}", what(), row.grant_root ? t("（{0}）", t("按长期授权 G{0}", row.grant_root)) : ""), tone: "" };
    case "receipt": {
      const action = core.gate.row(row.action), done = row.status === "done";
      const detail = core.journal.ownerReceipt(action, row.text, t);
      return { text: t("{0}：{1}", t(done ? "做成了" : "没做成"), what(action)) + (detail ? t("，") + brief(detail) : ""), tone: done ? "ok" : "error" };
    }
    case "unclear": return { text: t("结果不清楚：{0}，{1}", what(), row.text), tone: "error" };
    case "stop": return { text: t("停止：{0}", row.text), tone: "" };
    case "web": { const { url, query } = JSON.parse(row.text) as { url?: string; query?: string }; return { text: t("{0}：{1}", t(row.status === "search" ? "搜" : row.status === "denied" ? "拦下，没登记的地址" : "连网"), url ?? query ?? ""), tone: row.status === "denied" ? "error" : "faint" }; }
    case "command": {
      const { code, why, what, job, files } = JSON.parse(row.text) as { code: number | null; why?: string; what?: string; job?: string; files?: string[] };
      if (row.status === "mended") return { text: t("技能的文件被改了，已经换回原样：{0}", (files ?? []).join(t("、"))), tone: "error" };
      const detail = what ? t("（{0}）", what) : "";
      const command = job ? t("{0} 的命令{1}", job, detail) : t("命令{0}", detail);
      const result = code === 0 ? t("跑完了") : t("没成，退出码 {0}", String(code));
      return { text: why ? t("{0}：{1}", command, why) : t("{0}{1}", command, result), tone: "faint" };
    }
    case "sort": return row.status === "error" ? { text: t("分拣没分成：{0}", row.text), tone: "error" } : { text: t("分拣：{0}，{1}", row.text, ({ wake: t("叫醒"), report: t("进汇报"), keep: t("只存着") } as Record<string, string>)[row.status]), tone: "faint" };
    case "usage": return { text: usageLine(row.text, row.amount, t), tone: "faint" };
    default: return { text: row.text, tone: "" };
  }
}
