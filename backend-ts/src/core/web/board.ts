/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh, locale, numberText, localize } from "./i18n.ts";
import { issueNumber } from "../packages/issues/number.ts";
import type { ArchivePage, ArchiveStatus, Board, BoardDetail, BoardIssue, Status } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { button, icon, note, tag } from "./dom.ts";
import { author, backTo, can, COLUMNS, issueView, reviewPill, THEN, TONE } from "./issueView.ts";
import { type CreateIssue, type IssueDraftSlot, newIssue } from "./newIssue.ts";
import type { SheetTab } from "./workspace.ts";
import { type LoadSteps, runsPanel } from "./runs.ts";

/** 看板：六栏，拖过去就算主人说了。能不能挪由插件定，这里只是先把明显不行的灰掉。 */
interface Tools {
  retry(agent: string): Promise<boolean>; create: CreateIssue; projects(): ProjectsView | undefined; instance(): string | undefined;
  move(issues: number[], to: Status, from?: "triage"): Promise<boolean>;
  reorder(issue: number, target: number, side: "before" | "after"): Promise<boolean>;
  archive(params: URLSearchParams): Promise<ArchivePage | undefined>;
  detail(id: number): Promise<BoardDetail | undefined>;
  steps: LoadSteps;
  /** 开了或关了详情，外面要重排。 */
  picked(): void;
  chat(): void;
  askIssue?(issue: BoardIssue): void;
  chatLabel?(): string;
  confirmCancellation?(issues: BoardIssue[]): Promise<boolean>;
  draftFor?(instance: string | undefined, filter: string): IssueDraftSlot;
  /** 单独打开一张，空着是回看板。 */
  go(item: string): void;
}
export interface BoardPanel {
  root: HTMLElement; side: HTMLElement; open(): boolean; close(): void;
  newTask(project?: string, created?: (id: number) => void): void;
  show(board: Board, item: string, filter?: number): void;
}

export function boardPanel(tools: Tools): BoardPanel {
  const root = tag("section", "lab-board"), side = tag("div", "lab-side-body lab-issue-drawer");
  let board: Board = { issues: [] }, project = "", picked = 0, held: BoardIssue | undefined, drawn = "", asked = "", detail: BoardDetail | undefined, missed = false, full = false;

  let chosen: SheetTab | undefined;
  const search = tag("input", "ds-input", { type: "search", maxlength: "200" });
  const controls = tag("div", "lab-actions"), columns = tag("div", "lab-columns");
  const heading = tag("h1"), filterBox = tag("div", "lab-board-filter");
  const bar = tag("div", "lab-board-bar", {}, heading, filterBox, search, controls), sheet = tag("article", "lab-issue", { hidden: "" });
  root.append(bar, columns, sheet);
  const selected = new Set<number>(), runs = runsPanel(tools.steps);
  let busy = false, query = "", timer: ReturnType<typeof setTimeout> | undefined;
  const archived = ["done", "cancelled"] as const;
  let scope = "";
  type Older = ArchivePage & { loading?: boolean; failed?: boolean };
  let older: Partial<Record<ArchiveStatus, Older>> = {};
  function cards() {
    // 老卡退回待定时，以刚推来的状态为准，旧页里不要再摆一次。
    const visible = query || project ? board.issues.filter(one => one.status !== "done" && one.status !== "cancelled") : board.issues;
    const live = new Set(visible.map(one => one.id));
    return [...visible, ...archived.flatMap(status => older[status]?.issues.filter(one => !live.has(one.id)) ?? [])];
  }

  // 快照只带最近的，按该栏末张的时间和编号接着翻。换了搜索词就丢掉旧请求的回信。
  async function more(status: ArchiveStatus) {
    const page: Older = older[status] ??= { issues: [], more: true };
    const last = page.issues.at(-1) ?? (!project && !query ? board.issues.filter(one => one.status === status).at(-1) : undefined);
    if (page.loading) return;
    page.loading = true;
    draw();
    const params = new URLSearchParams({ status, q: query, project });
    if (last) { params.set("at", String(last.at)); params.set("id", String(last.id)); }
    const result = await tools.archive(params);
    if (older[status] !== page) return;
    page.loading = false;
    page.failed = !result;
    if (result) { page.issues.push(...result.issues); page.more = result.more; }
    draw();
  }
  function resetArchive() {
    older = {};
    clearTimeout(timer);
    if (query || project) timer = setTimeout(() => {
      for (const status of archived) void more(status);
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
      if (to === "cancelled" && ids.length > 1 && tools.confirmCancellation) {
        const instance = tools.instance();
        const targets = board.issues.filter(one => one.status === "triage" && selected.has(one.id));
        if (targets.length !== ids.length || !await tools.confirmCancellation(targets)) return;
        // 确认期间任务可能被别处接走，不把一批偷偷缩成另一批。
        if (tools.instance() !== instance || ids.some(id => !selected.has(id))) return;
        const latest = new Map(board.issues.map(one => [one.id, one]));
        if (targets.some(one => latest.get(one.id)?.at !== one.at || latest.get(one.id)?.status !== "triage")) return;
      }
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
  function pick(id: number): void { chosen = undefined; picked = id; asked = ""; detail = undefined; missed = false; tools.picked(); draw(); }

  // 创建回执和推来的看板，哪个先到都按真实编号打开，切换项目后也看得到。
  let reveal = 0;
  function refresh(): void {
    const made = reveal && board.issues.find(one => one.id === reveal);
    if (!made) return draw();
    reveal = 0;
    if (query) { search.value = query = ""; resetArchive(); selected.clear(); }
    if (project) chooseProject(made.projectId ? String(made.projectId) : "other");
    pick(made.id);
    root.querySelector<HTMLElement>(`[data-id="${made.id}"] .lab-card-open`)?.focus();
  }
  const add = tag("button", "ds-btn", { type: "button" });
  localize(() => {
    root.ariaLabel = heading.textContent = t("board");
    side.ariaLabel = t("issueDetails");
    search.placeholder = search.ariaLabel = t("searchIssues");
    add.replaceChildren(icon("plus", 14), t("newTask"));
  });
  function newTask(name?: string, created?: (id: number) => void) {
    const projects = tools.projects();
    const filter = name ?? projects?.projects.find(one => String(one.id) === project)?.name ?? "";
    newIssue(filter, projects, tools.create, created ?? (id => { reveal = id; refresh(); }), tools.draftFor?.(tools.instance(), filter));
  }
  add.onclick = () => newTask();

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
      reviewPill(one),
      note(`${one.project}${one.machine === zh.localMachine ? "" : t("parenthetical", one.machine)}${one.imageCount ? t("imageCount", one.imageCount) : ""}`),
      one.then || depends ? note([one.then && t(THEN[one.then]), depends].filter(Boolean).join(t("comma"))) : null,
      one.note && one.status !== "done" && one.status !== "cancelled" ? tag("p", "lab-card-why", { "data-tone": one.reviewState && one.reviewState !== "held" ? "idle" : one.status }, one.note) : null);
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
  function column([id, title]: typeof COLUMNS[number], issues: BoardIssue[]): HTMLElement {
    const name = t(title);
    const list = tag("div", "lab-column-list", {}, ...issues.map(card));
    if (id === "done" || id === "cancelled") {
      const page = older[id];
      if (page?.more ?? board.more?.[id]) list.append(button(page?.loading ? t("searching") : page?.failed ? t("tryAgain") : t("earlier"), () => more(id), { small: true, off: page?.loading }));
    }
    if (id === "queued" && !issues.length && !query && !project && board.issues.some(one => can(one, "queued"))) {
      list.append(note(t("noQueue")));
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
    const entries = tools.projects()?.projects ?? [];
    if (!entries.length && !project) return null;
    const labels = new Map([["", t("allProjects")], ...entries.filter(one => !one.hidden).map(one => [String(one.id), one.name] as const), ["other", t("otherProjects")]]);
    const choose = tag("select", "", { "aria-label": t("filterProjects") }, ...[...labels].map(([key, name]) =>
      tag("option", "", { value: key, ...(key === project ? { selected: "" } : {}) }, name)));
    choose.onchange = () => { chooseProject(choose.value); if (picked) pick(0); else draw(); };
    return tag("span", "ds-chip-select", {}, labels.get(project) ?? t("allProjects"), icon("chevron-up", 13), choose);
  }
  function chooseProject(value: string) {
    if (project === value) return;
    project = value;
    columns.scrollLeft = columns.scrollTop = 0;
    if (scope) try { localStorage.setItem(scope, value); } catch { /* 当前页面仍可筛选。 */ }
    selected.clear();
    resetArchive();
  }
  function draw(): void {
    if (held) return; // 拖到一半重画，手里那张就没了
    const projects = tools.projects()?.projects.map(({ id, name, hidden }) => [id, name, hidden]);
    const text = JSON.stringify([locale(), board, projects, project, picked, query, older, [...selected], busy]);
    if (text !== drawn) {
      drawn = text;
      const at = [...columns.querySelectorAll(".lab-column-list")].map(node => node.scrollTop);
      const retries = (board.waits ?? []).map(({ agent, name }) => tag("div", "lab-actions", {},
        note(t("quotaWaiting", name)), button(t("retryNow"), () => tools.retry(agent), { small: true, title: t("retryHint", name) })));
      const choose = filter();
      const id = issueNumber(query);
      const issues = cards().filter(one => (!project || (one.projectId ? String(one.projectId) : "other") === project) &&
        (id === undefined ? one.title.toLowerCase().includes(query.toLowerCase()) : one.id === id));
      const noMatches = (query || project) && !issues.length && archived.every(id => older[id]?.more === false && !older[id]?.failed);
      filterBox.replaceChildren(...(choose ? [choose] : []));
      controls.replaceChildren(...retries, ...(noMatches ? [note(t("noIssues"))] : []), tag("span", "spacer"), add);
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
    const one = cards().find(issue => issue.id === picked) ?? (full && detail?.issue.id === picked ? detail.issue : undefined);
    if (!one) {
      if (!picked) return;
      if (!full) { picked = 0; tools.picked(); return; }
      if (asked === `#${picked}`) return;
      asked = `#${picked}`;
      load(picked, asked);
      return blank();
    }
    const version = locale() + JSON.stringify(one);
    if (version === asked) return;
    asked = version;
    load(one.id, version);
    fill(one);
  }
  function load(id: number, version: string): void {
    missed = false;
    void tools.detail(id).then(got => {
      if (asked !== version) return;
      if (got) detail = got;
      missed = !got;
      const one = cards().find(issue => issue.id === id) ?? got?.issue;
      if (!one) return blank();
      asked = locale() + JSON.stringify(one);
      fill(one);
    });
  }
  function fill(one: BoardIssue): void {
    const mine = detail?.issue.id === one.id ? detail : undefined;
    const { askIssue } = tools;
    (full ? sheet : side).replaceChildren(...issueView(one, {
      chat: askIssue ? () => askIssue(one) : tools.chat, chatLabel: tools.chatLabel?.(), chosen, choose: tab => { chosen = tab; },
      detail: mine, missed, runs: mine ? runs.show(one.id, mine.runs) : null, move, reload: async () => { load(one.id, asked); fill(one); },
      close: () => full ? tools.go("") : pick(0), expand: () => tools.go(String(one.id)),
    }, full));
  }
  /** 单独一页要的那张不在看板上摆着的里头，先按编号去拿。 */
  function blank(): void { sheet.replaceChildren(tag("header", "lab-issue-top", {}, backTo(() => tools.go("")), note(missed ? t("issueFailed") : t("loadingIssue")))); }
  /** 网址说单独看哪张。空着就是看板。 */
  function route(item: string): void {
    const id = /^\d+$/.test(item) ? Number(item) : 0;
    if (id ? full && picked === id : !full) return;
    full = !!id;
    bar.hidden = columns.hidden = full;
    sheet.hidden = !full;
    if (full) { sheet.replaceChildren(); sheet.scrollTop = 0; }
    pick(id);
  }
  return { root, side, newTask, open: () => !!picked && !full, close: () => { if (picked && !full) pick(0); }, show(next, item, filterId) {
    route(item);
    const instance = tools.instance(), key = instance ? `xuanwu:${instance}:board-project` : "";
    if (key !== scope) {
      scope = key;
      let saved = "";
      try { saved = key ? localStorage.getItem(key) ?? "" : ""; } catch { /* 当前页面仍可筛选。 */ }
      chooseProject(saved);
    }
    const registered = tools.projects();
    if (filterId) {
      search.value = query = "";
      chooseProject(registered?.projects.some(one => !one.hidden && one.id === filterId) ? String(filterId) : "");
      resetArchive();
      if (!full && picked) pick(0);
    }
    if (project && project !== "other" && registered && !registered.projects.some(one => !one.hidden && String(one.id) === project)) chooseProject("");
    const recent = (data: Board) => data.issues.filter(one => one.status === "done" || one.status === "cancelled");
    const changed = JSON.stringify(recent(board)) !== JSON.stringify(recent(next)) || JSON.stringify(board.more) !== JSON.stringify(next.more);
    board = next;
    if (changed) resetArchive();
    refresh();
  } };
}
