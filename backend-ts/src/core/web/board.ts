/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { issueNumber } from "../packages/issues/number.ts";
import type { ArchivePage, ArchiveStatus, Board, BoardDetail, BoardIssue, Status } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, note, prose, tag } from "./dom.ts";
import { type CreateIssue, newIssue } from "./newIssue.ts";
import { fileLink } from "./uploads.ts";

/** 看板：六栏，拖过去就算主人说了。能不能挪由插件定，这里只是先把明显不行的灰掉。 */
const COLUMNS: Array<[Status, string, string]> = [["triage", "待定", "还没有。Codex、Claude 提的，玄武看到的，都先停在这里"], ["queued", "排队", "拖到这里就开始"], ["doing", "在做", "轮到了会自己过来"], ["needs_user", "等你", "没有要你定的"], ["done", "完成", "验过的在这里"], ["cancelled", "取消", "没有"]];
const NAME = Object.fromEntries(COLUMNS.map(([id, name]) => [id, name])) as Record<Status, string>;
const TONE: Record<Status, string> = { triage: "idle", queued: "idle", doing: "running", needs_user: "error", done: "ok", cancelled: "idle" };
const THEN = { push: "做完推送", deploy: "做完上线" };
const can = (one: BoardIssue, to: Status) => to !== "doing" && to !== one.status && !(to === "queued" && (one.status === "done" || one.status === "cancelled")) && !(one.running && to !== "cancelled" && to !== "triage");

interface Tools {
  retry(agent: string): Promise<boolean>; create: CreateIssue; projects(): ProjectsView | undefined;
  move(issues: number[], to: Status, from?: "triage"): Promise<boolean>;
  reorder(issue: number, target: number, side: "before" | "after"): Promise<boolean>;
  archive(params: URLSearchParams): Promise<ArchivePage | undefined>;
  detail(id: number): Promise<BoardDetail | undefined>;
  /** 开了或关了详情，外面要重排。 */
  picked(): void;
}
export interface BoardPanel { root: HTMLElement; side: HTMLElement; open(): boolean; close(): void; show(board: Board): void }

export function boardPanel(tools: Tools): BoardPanel {
  const root = tag("section", "lab-board", { "aria-label": "看板" }), side = tag("div", "lab-side-body", { "aria-label": "issue 详情" });
  let board: Board = { issues: [] }, project = "", picked = 0, held: BoardIssue | undefined, drawn = "", asked = "", detail: BoardDetail | undefined, missed = false;

  const search = tag("input", "ds-input", { type: "search", placeholder: "搜编号或标题", "aria-label": "搜编号或标题", maxlength: "200" });
  const controls = tag("div", "lab-actions"), columns = tag("div", "lab-columns");
  root.append(tag("div", "lab-board-bar", {}, search, controls), columns);
  const selected = new Set<number>();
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
    const all = check("全选待定", n === issues.length, on => {
      selected.clear();
      if (on) for (const one of issues) selected.add(one.id);
    });
    all.indeterminate = n > 0 && n < issues.length;
    return tag("div", "lab-bulk", {}, tag("label", "lab-note", {}, all, "全选"), note(`已选 ${n} 个`),
      n > 200 ? tag("p", "lab-note lab-limit", {}, "一次最多选 200 个") : null,
      button("排队", () => batch("queued"), { small: true, off }),
      button("取消任务", () => batch("cancelled"), { small: true, off }));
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
  const add = tag("button", "ds-btn", { type: "button" }, icon("plus", 14), "新建 Issue");
  add.onclick = () => newIssue(project, tools.projects(), tools.create, id => { reveal = id; refresh(); });

  function card(one: BoardIssue): HTMLElement {
    const open = tag("button", "lab-card-open", { type: "button", ...(one.id === picked ? { "aria-current": "true" } : {}) }, one.title);
    open.onclick = () => pick(one.id === picked ? 0 : one.id);
    const box = one.status === "triage" ? check(`选择 ${one.ref}`, selected.has(one.id), on => {
      if (on) selected.add(one.id); else selected.delete(one.id);
    }) : null;
    const after = one.after.join("、");
    const depends = after && !(one.status === "queued" && one.note === `等 ${after} 完成`) && `依赖 ${after}`;
    const node = tag("article", "lab-card", { draggable: "true", "data-id": String(one.id) },
      tag("div", "lab-card-head", {}, tag("strong", "lab-issue-ref", {}, box, one.ref), tag("span", "ds-mono-label", {}, one.by)), open,
      note(`${one.project}${one.machine === "本机" ? "" : `（${one.machine}）`}${one.imageCount ? ` · ${one.imageCount} 张图片` : ""}`),
      one.then || depends ? note([one.then && THEN[one.then], depends].filter(Boolean).join("，")) : null,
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
  function column([id, name, empty]: typeof COLUMNS[number], issues: BoardIssue[]): HTMLElement {
    const list = tag("div", "lab-column-list", {}, ...(issues.length ? issues.map(card) : [note(query || project ? "没有匹配的任务" : empty)]));
    if (id === "done" || id === "cancelled") {
      const page = older[id];
      if (page?.more ?? board.more?.[id]) list.append(button(page?.loading ? "正在找…" : page?.failed ? "再试一次" : "看更早的", () => more(id), { small: true, off: page?.loading }));
    }
    const head = tag("header", "lab-column-head", {}, tag("span", "ds-status-pill", { "data-tone": TONE[id] }, name), tag("span", "ds-mono-label", {}, String(issues.length)));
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
    const choose = tag("select", "", { "aria-label": "只看哪个项目" }, ...["", ...all].map(one => tag("option", "", { value: one, ...(one === project ? { selected: "" } : {}) }, one || "全部项目")));
    choose.onchange = () => { project = choose.value; selected.clear(); draw(); };
    return tag("span", "ds-chip-select", {}, project || "全部项目", choose);
  }
  function draw(): void {
    if (held) return; // 拖到一半重画，手里那张就没了
    const text = JSON.stringify([board, project, picked, query, older, [...selected], busy]);
    if (text !== drawn) {
      drawn = text;
      const at = [...columns.querySelectorAll(".lab-column-list")].map(node => node.scrollTop);
      const retries = (board.waits ?? []).map(({ agent, name }) => tag("div", "lab-actions", {},
        note(`等 ${name} 额度恢复`), button("现在再试", () => tools.retry(agent), { small: true, title: `按排队顺序再派一个给 ${name}` })));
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
    const version = JSON.stringify(one);
    if (version === asked) return;
    asked = version;
    load(one, version);
    fill(one);
  }
  function load(one: BoardIssue, version: string): void {
    missed = false;
    void tools.detail(one.id).then(got => { if (asked !== version) return; if (got) detail = got; missed = !got; fill(one); });
  }
  const WORD: Array<[Status, (one: BoardIssue) => string, string]> = [["queued", one => one.status === "doing" || one.status === "needs_user" ? "再做" : "开始做", "play"], ["done", () => "算完成", "check"], ["triage", one => one.running ? "停下，退回待定" : "退回待定", "pause"], ["cancelled", one => one.running ? "停下，不做了" : "不做了", "x"]];
  function fill(one: BoardIssue): void {
    const close = tag("button", "ds-icon-btn", { type: "button", "aria-label": "收起详情" }, icon("x", 14));
    close.onclick = () => pick(0);
    side.replaceChildren(
      tag("section", "lab-section", {}, tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("strong", "lab-issue-ref", {}, one.ref), tag("div", "lab-row-title", {}, one.title)), close),
        tag("div", "lab-actions", {}, tag("span", "ds-status-pill", { "data-tone": TONE[one.status] }, NAME[one.status]), one.job ? tag("span", "ds-mono-label", {}, one.job) : null),
        one.note ? note(one.note) : null, note([`${one.project}${one.machine === "本机" ? "" : `（${one.machine}）`}`, `${one.by} 提的`, one.agent && `点名 ${one.agent}`, one.then && THEN[one.then], one.after.length && `依赖 ${one.after.join("、")}`].filter(Boolean).join("，")),
        tag("div", "lab-actions", {}, ...WORD.filter(([to]) => can(one, to)).map(([to, word, sign]) => button(word(one), () => move(one, to), { icon: sign, small: true })))),
      ...(detail ? [
        tag("section", "lab-section", {}, prose(detail.body),
          detail.files?.length ? tag("div", "lab-picks", { "aria-label": "图片附件" }, ...detail.files.map(fileLink)) : null),
        ...(detail.commits?.length ? [tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, "这件事的提交"),
          ...detail.commits.map(({ hash, subject }) => tag("div", "lab-journal", {}, tag("code", "", {}, hash), tag("span", "", {}, subject))))] : []),
        ...(detail.result ? [tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, "最近一次的结果"), prose(detail.result))] : []),
        tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, "来龙去脉"), ...detail.history.map(row => tag("div", "lab-journal", {}, tag("time", "ds-mono-label", {}, `${dayText(row.at)} ${clockText(row.at)}`), tag("span", "", {}, `${row.who}：${row.text}`)))),
      ] : [tag("section", "lab-section", {}, note(missed ? "正文没拿到。" : "正在拿正文…"), missed ? button("再拿一次", async () => { load(one, asked); fill(one); }, { small: true }) : null)]));
  }
  return { root, side, open: () => !!picked, close: () => { if (picked) pick(0); }, show(next) {
    const recent = (data: Board) => data.issues.filter(one => one.status === "done" || one.status === "cancelled");
    const changed = JSON.stringify(recent(board)) !== JSON.stringify(recent(next)) || JSON.stringify(board.more) !== JSON.stringify(next.more);
    board = next;
    if (changed) resetArchive();
    refresh();
  } };
}
