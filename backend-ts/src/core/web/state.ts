import type { BackupStatus } from "../backup/daily.ts";
import type { ModelView } from "./models.ts";
import type { McpView } from "../packages/mcp.ts";
import { type Attached, filesOf } from "../attachments.ts";
import type { Core } from "../core.ts";
import { atHour, DAY } from "../clock.ts";
import { usageLine } from "../usage.ts";
import type { Row } from "../db.ts";

/** 网页看到的全部东西。库里有什么就摆什么，页面自己不记事。 */
export interface State {
  /** 真用，还是外面全是编的试用。 */
  real: boolean;
  backup?: BackupStatus;
  /** 玄武的钟比真钟快多少毫秒。 */
  skew: number;
  forwarding: boolean;
  thinking: { from: string; name: string; tools: number } | null;
  /** 给主人看的提示，模型恢复了就是空的。 */
  problem: string | null;
  model: string;
  models?: ModelView;
  tokensToday: number; usdToday: number | null; unpriced: number; dailyUsdAlert: number;
  talk: Array<{ id: number; at: number; how: string; /** 从哪个入口。 */ from: string; text: string; did: string[]; files: Array<Pick<Attached, "id" | "kind" | "name" | "size">> }>;
  todos: Array<{ ref: string; title: string; by: string; state: string; next: string; nextAt: number | null; known: string }>;
  jobs: Array<{ ref: string; kind: string; task: string; progress: string; startedAt: number }>;
  waiting: Array<{ ref: string; kind: "countdown" | "held" | "card" | "later" | "started" | "unclear"; text: string; note: string; cause: string; when: string; seen: boolean; dueAt: number | null; latestAt: number | null }>;
  grants: Array<{ ref: string; ban: boolean; text: string; state: string; seen: boolean }>;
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
  asks: Array<{ ref: string; text: string }>;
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

export function stateOf(core: Core, { files, ...extra }: Pick<State, "real" | "backup" | "models" | "approvers" | "asks" | "bare" | "browsers" | "mcp" | "skew" | "forwarding" | "problem" | "devices" | "plugins" | "pages" | "spokeIn"> & { files?: { home: string; rules: { block?: string[]; allow?: string[] } } }): State {
  const { store, gate, clock, loop } = core;
  const now = clock.now(), today = core.journal.usage(atHour(now, 0));
  const turn = loop.current;
  return {
    ...extra,
    thinking: turn ? { from: turn.from, name: turn.name, tools: turn.tools } : null,
    model: core.options.brain.model.id,
    tokensToday: today.tokens, usdToday: today.usd, unpriced: today.unpriced, dailyUsdAlert: core.dailyUsdAlert,
    talk: store.all("select id, at, how, channel, text, did, files from conversation where held=0 order by at desc, id desc limit 200").reverse()
      .map(row => ({ id: row.id, at: row.at, how: row.how, from: row.channel, text: row.text, did: JSON.parse(row.did), files: filesOf(row).map(({ id, kind, name, size }) => ({ id, kind, name, size })) })),
    todos: store.all("select * from todos where state='open' or updated_at>=? order by case state when 'open' then 0 when 'stopped' then 1 else 2 end, updated_at desc limit 60", now - 7 * DAY)
      .map(row => ({ ref: `T${row.id}`, title: row.title, by: row.by_name, state: row.state, next: row.next_text ?? "", nextAt: row.next_at, known: row.known })),
    jobs: store.all("select * from jobs where state='running' order by id").map(row => ({ ref: `J${row.id}`, kind: row.kind, task: row.task, progress: row.progress, startedAt: row.started_at })),
    waiting: gate.open().map(row => {
      const plan = JSON.parse(row.spec) as { runAt?: number; condition?: string };
      const cause = JSON.parse(row.cause) as { name: string; words: string };
      const kind = row.state === "waiting" ? "later" : row.state === "counting" ? row.held ? "held" : "countdown" : row.state as "card" | "started" | "unclear";
      return {
        ref: `A${row.id}`, kind, text: gate.preview(row), note: row.note, cause: cause.words ? `${cause.name}：${cause.words.slice(0, 200)}` : cause.name, when: plan.condition ? `等“${plan.condition}”` : "",
        seen: !!row.shown_at, dueAt: row.due_at, latestAt: row.latest_at,
      };
    }),
    grants: gate.grants().map(row => ({ ref: `G${row.id}`, ban: row.kind === "ban", text: gate.describeGrant(row), state: row.state, seen: !!row.shown_at })),
    alarms: core.alarms.waiting().filter(row => !row.from_todo).map(row => ({ ref: `R${row.id}`, at: row.at, text: row.say ?? row.why, repeat: row.repeat, paused: row.state === "paused" })),
    memory: [...core.memory.list("owner"), ...core.memory.list("fact", 200)].sort((a, b) => b.id - a.id).map(row => ({ ref: `M${row.id}`, kind: row.kind, text: row.text, source: row.source, at: row.at })),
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
    journal: store.all("select * from journal where kind not in ('mark','call','file') and not (kind='command' and status='start') order by id desc limit 120").map(row => ({ id: row.id, at: row.at, ...journalLine(core, row) })),
  };
}

function journalLine(core: Core, row: Row): Pick<State["journal"][number], "text" | "tone"> {
  const what = () => `A${row.action} ${core.gate.preview(core.gate.row(row.action))}`;
  switch (row.kind) {
    case "turn": return { text: `开始看 ${row.text}`, tone: "faint" };
    case "model_error": return { text: `模型出错：${row.text}`, tone: "error" };
    case "start": return { text: `动手：${what()}${row.grant_root ? `（按长期授权 G${row.grant_root}）` : ""}`, tone: "" };
    case "receipt": return { text: `${row.status === "done" ? "做成了" : "没做成"}：${what()}${row.text ? `，${row.text.length > 300 ? `${row.text.slice(0, 300)}……` : row.text}` : ""}`, tone: row.status === "done" ? "ok" : "error" };
    case "unclear": return { text: `结果不清楚：${what()}，${row.text}`, tone: "error" };
    case "stop": return { text: `停止：${row.text}`, tone: "" };
    case "web": { const { url, query } = JSON.parse(row.text) as { url?: string; query?: string }; return { text: `${row.status === "search" ? "搜" : row.status === "denied" ? "拦下，没登记的地址" : "连网"}：${url ?? query}`, tone: row.status === "denied" ? "error" : "faint" }; }
    case "command": { const { code, why, what, job, files } = JSON.parse(row.text) as { code: number | null; why?: string; what?: string; job?: string; files?: string[] }; if (row.status === "mended") return { text: `技能的文件被改了，已经换回原样：${(files ?? []).join("、")}`, tone: "error" }; return { text: `${job ? `${job} 的` : ""}命令${what ? `（${what}）` : ""}${why ? `：${why}` : code === 0 ? "跑完了" : `没成，退出码 ${code}`}`, tone: "faint" }; }
    case "sort": return row.status === "error" ? { text: `分拣没分成：${row.text}`, tone: "error" } : { text: `分拣：${row.text}，${({ wake: "叫醒", report: "进汇报", keep: "只存着" } as Record<string, string>)[row.status]}`, tone: "faint" };
    case "usage": return { text: usageLine(row.text, row.amount), tone: "faint" };
    default: return { text: row.text, tone: "" };
  }
}
