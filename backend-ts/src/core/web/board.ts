/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh, locale, numberText, localize } from "./i18n.ts";
import { issueNumber } from "../packages/issues/number.ts";
import type { ArchivePage, ArchiveStatus, Board, BoardDetail, BoardIssue, Status } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, note, prose, tag } from "./dom.ts";
import { type CreateIssue, newIssue } from "./newIssue.ts";
import { type LoadSteps, runsPanel } from "./runs.ts";
import { fileLink } from "./uploads.ts";

/** 看板：六栏，拖过去就算主人说了。能不能挪由插件定，这里只是先把明显不行的灰掉。 */
const COLUMNS = [
  ["triage", "triage", "noTriage"], ["queued", "queue", "noQueue"], ["doing", "working", "noRunningIssues"],
  ["needs_user", "needsYou", "noDecisions"], ["done", "done", "noDone"], ["cancelled", "cancelled", "none"],
] as const;
const author = (name: string) => name === zh.owner ? t("owner") : name === zh.brand ? t("brand") : name;

const TONE: Record<Status, string> = { triage: "idle", queued: "idle", doing: "running", needs_user: "error", done: "ok", cancelled: "idle" };
const THEN = { push: "pushAfter", deploy: "deployAfter" } as const;
const can = (one: BoardIssue, to: Status) => to !== "doing" && to !== one.status && !(to === "queued" && (one.status === "done" || one.status === "cancelled")) && !(one.running && to !== "cancelled" && to !== "triage");

interface Tools {
  retry(agent: string): Promise<boolean>; create: CreateIssue; projects(): ProjectsView | undefined;
  move(issues: number[], to: Status, from?: "triage"): Promise<boolean>;
  reorder(issue: number, target: number, side: "before" | "after"): Promise<boolean>;
  archive(params: URLSearchParams): Promise<ArchivePage | undefined>;
  detail(id: number): Promise<BoardDetail | undefined>;
  steps: LoadSteps;
  /** 开了或关了详情，外面要重排。 */
  picked(): void;
}
export interface BoardPanel { root: HTMLElement; side: HTMLElement; open(): boolean; close(): void; /** 从别处点过来，看这一张。 */ reveal(id: number): void; show(board: Board): void }

export function boardPanel(tools: Tools): BoardPanel {
  const root = tag("section", "lab-board"), side = tag("div", "lab-side-body");
  let board: Board = { issues: [] }, project = "", picked = 0, held: BoardIssue | undefined, drawn = "", asked = "", detail: BoardDetail | undefined, missed = false;

  const search = tag("input", "ds-input", { type: "search", maxlength: "200" });
  const controls = tag("div", "lab-actions"), columns = tag("div", "lab-columns");
  root.append(tag("div", "lab-board-bar", {}, search, controls), columns);
  const selected = new Set<number>(), runs = runsPanel(tools.steps);
  let busy = false, query = "", timer: ReturnType<typeof setTimeout> | undefined;
  const archived = ["done", "cancelled"] as const;
  type Older = ArchivePage & { loading?: boolean; failed?: boolean };
  let older: Partial<Record<ArchiveStatus, Older>> = {};
  function cards() {
    // 老卡退回待定时，以刚推来的状态为准，旧页里不要再摆一次。
    const live = new Set(board.issues.map(one => one.id));
    return [...board.issues, ...archived.flatMap(status => older[status]?.issues.filter(one => !live.has(one.id)) ?? [])];
  }

  // 快照只带最近的，按该栏末张的时间和编号接着翻。换了搜索词就丢掉旧请求的回信。
  async function more(status: ArchiveStatus) {
    const page: Older = older[status] ??= { issues: [], more: true };
    const last = page.issues.at(-1) ?? board.issues.filter(one => one.status === status).at(-1);
    if (!last || page.loading) return;
    page.loading = true;
    draw();
    const result = await tools.archive(new URLSearchParams({ status, q: query, at: String(last.at), id: String(last.id) }));
    if (older[status] !== page) return;
    page.loading = false;
    page.failed = !result;
    if (result) { page.issues.push(...result.issues); page.more = result.more; }
    draw();
  }
  function resetArchive() {
    older = {};
    clearTimeout(timer);
    if (query) timer = setTimeout(() => {
      for (const status of archived) if (board.more?.[status]) void more(status);
    }, 180);
  }
  search.oninput = () => {
    query = search.value.trim();
    selected.clear();
    resetArchive();
    columns.replaceChildren();
    drawn = "";
    columns.scrollLeft = 0;
    draw();
  };

  const move = (one: BoardIssue, to: Status) => tools.move([one.id], to);
  async function batch(to: "queued" | "cancelled") {
    if (busy || !selected.size || selected.size > 200) return;
    const ids = [...selected].sort((a, b) => a - b);
    busy = true;
    draw();
    try {
      if (await tools.move(ids, to, "triage")) selected.clear();
    } finally { busy = false; draw(); }
  }
  function check(label: string, checked: boolean, change: (on: boolean) => void) {
    const box = tag("input", "", { type: "checkbox", "aria-label": label });
    box.checked = checked;
    box.disabled = busy;
    box.onchange = () => { change(box.checked); draw(); };
    return box;
  }
  function bulk(issues: BoardIssue[]) {
    const n = selected.size, off = busy || !n || n > 200;
    const all = check(t("selectTriage"), n === issues.length, on => {
      selected.clear();
      if (on) for (const one of issues) selected.add(one.id);
    });
    all.indeterminate = n > 0 && n < issues.length;
    return tag("div", "lab-bulk", {}, tag("label", "lab-note", {}, all, t("selectAll")), note(t("selected", n)),
      n > 200 ? tag("p", "lab-note lab-limit", {}, t("selectionLimit")) : null,
      button(t("queue"), () => batch("queued"), { small: true, off }),
      button(t("cancelTasks"), () => batch("cancelled"), { small: true, off }));
  }
  function pick(id: number): void { picked = id; asked = ""; detail = undefined; missed = false; tools.picked(); draw(); }

  // 创建回执和推来的看板，哪个先到都按真实编号打开，切换项目后也看得到。
  let reveal = 0;
  function refresh(): void {
    const made = reveal && board.issues.find(one => one.id === reveal);
    if (!made) return draw();
    reveal = 0;
    if (query) { search.value = query = ""; resetArchive(); selected.clear(); }
    if (project) project = made.project;
    pick(made.id);
    root.querySelector<HTMLElement>(`[data-id="${made.id}"] .lab-card-open`)?.focus();
  }
  const add = tag("button", "ds-btn", { type: "button" });
  localize(() => {
    root.ariaLabel = t("board");
    side.ariaLabel = t("issueDetails");
    search.placeholder = search.ariaLabel = t("searchIssues");
    add.replaceChildren(icon("plus", 14), t("newIssue"));
  });
  add.onclick = () => newIssue(project, tools.projects(), tools.create, id => { reveal = id; refresh(); });

  function card(one: BoardIssue): HTMLElement {
    const open = tag("button", "lab-card-open", { type: "button", ...(one.id === picked ? { "aria-current": "true" } : {}) }, one.title);
    open.onclick = () => pick(one.id === picked ? 0 : one.id);
    const box = one.status === "triage" ? check(t("selectIssue", one.ref), selected.has(one.id), on => {
      if (on) selected.add(one.id); else selected.delete(one.id);
    }) : null;
    const after = one.after.join(t("listSeparator"));
    const depends = after && !(one.status === "queued" && one.note === zh.waitingFor.replace("{0}", one.after.join(zh.listSeparator))) && t("depends", after);
    const node = tag("article", "lab-card", { draggable: "true", "data-id": String(one.id) },
      tag("div", "lab-card-head", {}, tag("strong", "lab-issue-ref", {}, box, one.ref), tag("span", "ds-mono-label", {}, author(one.by))), open,
      note(`${one.project}${one.machine === zh.localMachine ? "" : t("parenthetical", one.machine)}${one.imageCount ? t("imageCount", one.imageCount) : ""}`),
      one.then || depends ? note([one.then && t(THEN[one.then]), depends].filter(Boolean).join(t("comma"))) : null,
      one.note && one.status !== "done" && one.status !== "cancelled" ? tag("p", "lab-card-why", { "data-tone": one.status }, one.note) : null);
    node.ondragstart = event => { held = one; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("text/plain", one.ref); setTimeout(() => mark(held)); };
    node.ondragend = () => { held = undefined; mark(); draw(); };
    return node;
  }
  function accepts(one: BoardIssue, id: Status) {
    if (one.status === "queued" && id === "queued") return true;
    if (selected.has(one.id)) return !busy && selected.size <= 200 && (id === "queued" || id === "cancelled");
    return can(one, id);
  }
  function mark(one?: BoardIssue): void {
    for (const node of columns.querySelectorAll<HTMLElement>(".lab-column")) {
      if (one) node.dataset.drop = accepts(one, node.dataset.status as Status) ? "yes" : "no"; else delete node.dataset.drop;
      delete node.dataset.over;
    }
    for (const node of columns.querySelectorAll<HTMLElement>("[data-insert]")) delete node.dataset.insert;
  }
  /** 只告诉后端拖到谁的前后，筛选掉的卡仍在原来的队里。 */
  function insertion(list: HTMLElement, y: number) {
    const nodes = [...list.querySelectorAll<HTMLElement>(".lab-card")];
    const node = nodes.find(row => row.getBoundingClientRect().bottom >= y) ?? nodes.at(-1);
    if (!node || Number(node.dataset.id) === held?.id) return;
    const rect = node.getBoundingClientRect();
    const side = y < rect.top + rect.height / 2 ? "before" : "after";
    node.dataset.insert = side;
    return { target: Number(node.dataset.id), side } as const;
  }
  function column([id, title, hint]: typeof COLUMNS[number], issues: BoardIssue[]): HTMLElement {
    const name = t(title), empty = t(hint);
    const list = tag("div", "lab-column-list", {}, ...(issues.length ? issues.map(card) : [note(query || project ? t("noIssues") : empty)]));
    if (id === "done" || id === "cancelled") {
      const page = older[id];
      if (page?.more ?? board.more?.[id]) list.append(button(page?.loading ? t("searching") : page?.failed ? t("tryAgain") : t("earlier"), () => more(id), { small: true, off: page?.loading }));
    }
    const head = tag("header", "lab-column-head", {}, tag("span", "ds-status-pill", { "data-tone": TONE[id] }, name), tag("span", "ds-mono-label", {}, numberText(issues.length)));
    const node = tag("section", "lab-column", { "data-status": id, "aria-label": name }, head,
      id === "triage" && issues.length ? bulk(issues) : null, list);
    node.ondragover = event => {
      if (!held || !accepts(held, id)) return;
      event.preventDefault();
      node.dataset.over = "";
      if (id === "queued" && held.status === id) {
        list.querySelector("[data-insert]")?.removeAttribute("data-insert");
        insertion(list, event.clientY);
      }
    };
    node.ondragleave = event => {
      if (!node.contains(event.relatedTarget as Node | null)) {
        delete node.dataset.over;
        list.querySelector("[data-insert]")?.removeAttribute("data-insert");
      }
    };
    node.ondrop = event => {
      event.preventDefault();
      if (!held || !accepts(held, id)) return;
      if (id === "queued" && held.status === id) {
        const spot = insertion(list, event.clientY);
        if (spot) void tools.reorder(held.id, spot.target, spot.side);
      } else if (selected.has(held.id) && (id === "queued" || id === "cancelled")) void batch(id);
      else void move(held, id);
    };
    return node;
  }
  function filter(): HTMLElement | null {
    const all = [...new Set(cards().map(one => one.project))].sort();
    if (project && !all.includes(project)) project = "";
    if (all.length < 2) return null;
    const choose = tag("select", "", { "aria-label": t("filterProjects") }, ...["", ...all].map(one => tag("option", "", { value: one, ...(one === project ? { selected: "" } : {}) }, one || t("allProjects"))));
    choose.onchange = () => { project = choose.value; selected.clear(); draw(); };
    return tag("span", "ds-chip-select", {}, project || t("allProjects"), choose);
  }
  function draw(): void {
    if (held) return; // 拖到一半重画，手里那张就没了
    const text = JSON.stringify([locale(), board, project, picked, query, older, [...selected], busy]);
    if (text !== drawn) {
      drawn = text;
      const at = [...columns.querySelectorAll(".lab-column-list")].map(node => node.scrollTop);
      const retries = (board.waits ?? []).map(({ agent, name }) => tag("div", "lab-actions", {},
        note(t("quotaWaiting", name)), button(t("retryNow"), () => tools.retry(agent), { small: true, title: t("retryHint", name) })));
      const choose = filter();
      controls.replaceChildren(...(choose ? [choose] : []), ...retries, tag("span", "spacer"), add);
      const id = issueNumber(query);
      const issues = cards().filter(one => (!project || one.project === project) &&
        (id === undefined ? one.title.toLowerCase().includes(query.toLowerCase()) : one.id === id));
      const available = new Set(issues.filter(one => one.status === "triage").map(one => one.id));
      for (const id of selected) if (!available.has(id)) selected.delete(id);
      const firstHit = query && !columns.querySelector(".lab-card");
      columns.replaceChildren(...COLUMNS.map(one => column(one, issues.filter(issue => issue.status === one[0]))));
      columns.querySelectorAll(".lab-column-list").forEach((node, index) => { node.scrollTop = at[index] ?? 0; });
      if (firstHit) columns.querySelector(".lab-card")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    drawSide();
  }
  function drawSide(): void {
    const one = cards().find(issue => issue.id === picked);
    if (!one) { if (picked) { picked = 0; tools.picked(); } return; }
    const version = locale() + JSON.stringify(one);
    if (version === asked) return;
    asked = version;
    load(one, version);
    fill(one);
  }
  function load(one: BoardIssue, version: string): void {
    missed = false;
    void tools.detail(one.id).then(got => { if (asked !== version) return; if (got) detail = got; missed = !got; fill(one); });
  }
  const WORD: Array<[Status, (one: BoardIssue) => string, string]> = [["queued", one => one.status === "doing" || one.status === "needs_user" ? t("rerun") : t("run"), "play"], ["done", () => t("markDone"), "check"], ["triage", one => one.running ? t("stopAndReturn") : t("returnTriage"), "pause"], ["cancelled", one => one.running ? t("stopAndCancel") : t("cancelIssue"), "x"]];
  function fill(one: BoardIssue): void {
    const close = tag("button", "ds-icon-btn", { type: "button", "aria-label": t("closeDetails") }, icon("x", 14));
    close.onclick = () => pick(0);
    side.replaceChildren(
      tag("section", "lab-section", {}, tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("strong", "lab-issue-ref", {}, one.ref), tag("div", "lab-row-title", {}, one.title)), close),
        tag("div", "lab-actions", {}, tag("span", "ds-status-pill", { "data-tone": TONE[one.status] }, t(COLUMNS.find(([id]) => id === one.status)![1])), one.job ? tag("span", "ds-mono-label", {}, one.job) : null),
        one.note ? note(one.note) : null, note([`${one.project}${one.machine === zh.localMachine ? "" : t("parenthetical", one.machine)}`, t("author", author(one.by)), one.agent && t("assignedTo", one.agent), one.speed && `${t("speed")} ${one.speed}`, one.then && t(THEN[one.then]), one.after.length && t("depends", one.after.join(t("listSeparator")))].filter(Boolean).join(t("comma"))),
        tag("div", "lab-actions", {}, ...WORD.filter(([to]) => can(one, to)).map(([to, word, sign]) => button(word(one), () => move(one, to), { icon: sign, small: true })))),
      ...(detail ? [
        tag("section", "lab-section", {}, prose(detail.body),
          detail.files?.length ? tag("div", "lab-picks", { "aria-label": t("images") }, ...detail.files.map(fileLink)) : null),
        ...(detail.commits?.length ? [tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, t("commits")),
          ...detail.commits.map(({ hash, subject }) => tag("div", "lab-journal", {}, tag("code", "", {}, hash), tag("span", "", {}, subject))))] : []),
        ...(detail.result ? [tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, t("latestResult")), prose(detail.result))] : []),
        ...[runs.show(one.id, detail.runs)].filter(kid => !!kid),
        tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, t("history")), ...detail.history.map(row => tag("div", "lab-journal", {}, tag("time", "ds-mono-label", {}, `${dayText(row.at)} ${clockText(row.at)}`), tag("span", "", {}, t("attributed", author(row.who), row.text))))),
      ] : [tag("section", "lab-section", {}, note(missed ? t("issueFailed") : t("loadingIssue")), missed ? button(t("reload"), async () => { load(one, asked); fill(one); }, { small: true }) : null)]));
  }
  return { root, side, open: () => !!picked, close: () => { if (picked) pick(0); }, reveal: id => { reveal = id; refresh(); }, show(next) {
    const recent = (data: Board) => data.issues.filter(one => one.status === "done" || one.status === "cancelled");
    const changed = JSON.stringify(recent(board)) !== JSON.stringify(recent(next)) || JSON.stringify(board.more) !== JSON.stringify(next.more);
    board = next;
    if (changed) resetArchive();
    refresh();
  } };
}
