import type { Board, BoardIssue } from "../packages/issues/issues.ts";
import { DAY } from "../clock.ts";
import { settingsRoute } from "./settings.ts";
import type { State } from "./state.ts";

/** 首页摆哪些、角标数几件、哪一页露哪些卡。只算，不画。 */
type Todo = State["todos"][number];
export interface Delivered { ref: string; title: string; result: string; at: number; issue?: number; review?: string; watch?: boolean }
export interface Doing { ref: string; title: string; note: string; at: number; issue?: number; /** 能单独停的活。 */ job?: string }
export interface Home { picking: Todo[]; questions: Todo[]; issues: Array<BoardIssue & { dismissVersion?: string }>; delivered: Delivered[]; todos: Todo[]; doing: Doing[]; queued: number }

const issuesOf = (s: State) => (s.pages.find(page => page.id === "issues")?.view as Board | undefined)?.issues ?? [];
const asked = (s: State) => s.todos.filter(todo => todo.state === "open" && todo.asking);
export const issueQuestion = (id: number) => `issue:${id}:question`;
const undecided = (s: State) => issuesOf(s).flatMap(one => {
  if (one.status !== "needs_user") return [];
  if (!s.dismissible) return [one];
  const dismissVersion = s.dismissible[issueQuestion(one.id)];
  return dismissVersion ? [{ ...one, dismissVersion }] : [];
});

/** 要主人动手才能往下走的有几件。自己会往下走的（倒计时、定好时间的）不算。 */
export const waitingCount = (s: State): number =>
  s.subjectCounts?.waiting ?? (s.asks.length + s.waiting.filter(row => row.kind === "card").length + s.grants.filter(row => row.state === "card").length + asked(s).length + undecided(s).length);

/** 交代往往很长，只要第一行有字的，去掉标题的井号。 */
const headline = (task: string) => (task.split("\n").map(line => line.replace(/^#+\s*/, "").trim()).find(Boolean) ?? "").slice(0, 120);

export function homeOf(s: State, now: number): Home {
  const issues = issuesOf(s), since = now - 7 * DAY;
  // 同一张聊天任务已经在看板上。只收起重复的普通跟进，定时提醒和有独立操作的会话照旧。
  const plain = (todo: Todo) => !todo.watch && !todo.sessionTask && !todo.takeover && todo.nextAt == null;
  const active = new Set(issues.filter(one => one.status === "doing" && one.todo).map(one => `T${one.todo}`));
  const finished = issues.filter(one => one.status === "done" && one.at > since);
  const covered = new Set(finished.filter(one => one.todo).map(one => `T${one.todo}`));
  const delivered: Delivered[] = [
    ...(s.subjectResults ?? []).map(one => ({ ref: one.jobRef ?? "", title: one.title, result: one.summary, at: one.updatedAt, review: one.deliveryId })),
    ...finished.map(one => ({ ref: one.ref, title: one.title, result: one.note, at: one.at, issue: one.id })),
    ...s.todos.filter(todo => todo.state === "done" && todo.who !== "owner" && !(plain(todo) && covered.has(todo.ref))).map(todo => ({ ref: todo.ref, title: todo.title, result: todo.known, at: todo.at, watch: todo.watch })),
  ];
  const doing: Doing[] = s.jobs.map(job => {
    const issue = issues.find(one => one.job === job.ref);
    return { ref: job.ref, title: issue?.title ?? headline(job.task), ...(issue ? { issue: issue.id } : {}), note: job.progress, at: job.startedAt, job: job.ref };
  });
  const tasks = s.todos.filter(todo => todo.state === "open" && !todo.asking && todo.who !== "owner");
  const picking = tasks.filter(todo => s.sessionChoices?.includes(Number(todo.ref.slice(1))));
  const running = new Set(s.jobs.map(job => job.ref));
  return {
    questions: asked(s), issues: undecided(s),
    delivered: delivered.filter(one => one.at > since).sort((a, b) => b.at - a.at).slice(0, 3),
    picking, todos: tasks.filter(todo => !picking.includes(todo) && !(plain(todo) && active.has(todo.ref))),
    doing: [...doing, ...issues.filter(one => one.status === "doing" && !(one.job && running.has(one.job))).map(one => ({ ref: one.ref, title: one.title, issue: one.id, note: one.note, at: one.at }))],
    queued: issues.filter(one => one.status === "queued").length,
  };
}

/** 活叫什么：替 issue 干的用 issue 的标题。 */
export const jobTitle = (s: State, job: State["jobs"][number]): string => issuesOf(s).find(one => one.job === job.ref)?.title ?? headline(job.task);

/** 网址里斜杠后面那一截：哪张 issue、哪个会话。 */
export function itemOf(where: string): string {
  const at = where.indexOf("/");
  try { return at < 0 ? "" : decodeURIComponent(where.slice(at + 1)); } catch { return ""; }
}

/** 网址说的是哪一页。不认识的、插件关了的都回首页。 */
export function pageOf(where: string, s: State): string {
  if (where === "chat" || where === "letters") return "chat";
  if (where.startsWith("review/") && s.subjectsVersion) return "review";
  if (where.startsWith("watch/") && s.subjectsVersion) return "watch";
  if (where.startsWith("followup/") && s.subjectsVersion) return "followup";
  if (where.startsWith("takeover/") && s.subjectsVersion) return "takeover";
  if (settingsRoute(where, s)) return "settings";
  const [id] = where.split("/");
  return s.pages.some(page => page.id === id) ? id : "home";
}

/** 这一页上真摆出来的卡。别的页只弹会自己往下走的，要点的去首页点，侧栏上有数。 */
export function cardsOn(page: string, s: State): Pick<State, "asks" | "waiting" | "grants"> & { /** 玄武在对话里问的，按钮要跟着话走。首页自己会摆。 */ spoken?: Todo[] } {
  if (page === "chat") return { ...cardsOn("home", s), spoken: asked(s).filter(todo => todo.spoken) };
  if (page === "home") return { asks: s.asks, waiting: s.waiting, grants: s.grants.filter(row => row.state === "card") };
  return { asks: [], waiting: s.waiting.filter(row => row.kind === "countdown" || row.kind === "held"), grants: [] };
}

const readTitles = new WeakSet<HTMLElement>();
/** 既要看得到要做什么，也要点得到取消。命中检查同时覆盖滚动裁切和浮窗遮挡。 */
export function canReportCard(card: HTMLElement): boolean {
  const doc = card.ownerDocument;
  if (!card.isConnected || doc.visibilityState !== "visible" || doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return false;
  const title = card.querySelector<HTMLElement>(".title"), action = card.querySelector<HTMLButtonElement>(".actions button");
  if (!title || !action || action.disabled) return false;
  const start = title.getBoundingClientRect(), end = action.getBoundingClientRect();
  function exposed(node: HTMLElement, rect: DOMRect, y = rect.height / 2) {
    return rect.width > 0 && rect.height > 0 && node.contains(doc.elementFromPoint(rect.left + rect.width / 2, rect.top + y));
  }
  const visible = exposed(title, start, Math.min(10, start.height / 2));
  if (visible) readTitles.add(card);
  if (!readTitles.has(card) || !exposed(action, end)) return false;
  if (visible) return true;
  // 小屏长卡放不下两端时，允许从标题滚到按钮。重画的新卡必须重新看过。
  let room = doc.documentElement?.clientHeight ?? Infinity;
  for (let box = card.parentElement; box; box = box.parentElement) if (box.clientHeight) room = Math.min(room, box.clientHeight);
  return end.top + end.height - start.top > room;
}
