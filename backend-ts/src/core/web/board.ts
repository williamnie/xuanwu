/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Board, BoardDetail, BoardIssue, Status } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, tag } from "./dom.ts";
import { type CreateIssue, newIssue } from "./newIssue.ts";
import { fileLink } from "./uploads.ts";

/** 看板：六栏，拖过去就算主人说了。能不能挪由插件定，这里只是先把明显不行的灰掉。 */
const COLUMNS: Array<[Status, string, string]> = [["triage", "待定", "还没有。Codex、Claude 提的，玄武看到的，都先停在这里"], ["queued", "排队", "拖到这里就开始"], ["doing", "在做", "轮到了会自己过来"], ["needs_user", "等你", "没有要你定的"], ["done", "完成", "验过的在这里"], ["cancelled", "取消", "没有"]];
const NAME = Object.fromEntries(COLUMNS.map(([id, name]) => [id, name])) as Record<Status, string>;
const TONE: Record<Status, string> = { triage: "idle", queued: "idle", doing: "running", needs_user: "error", done: "ok", cancelled: "idle" };
const THEN = { push: "做完推送", deploy: "做完上线" };
const can = (one: BoardIssue, to: Status) => to !== "doing" && to !== one.status && !(to === "queued" && (one.status === "done" || one.status === "cancelled")) && !(one.running && to !== "cancelled" && to !== "triage");

interface Tools { retry(agent: string): Promise<boolean>; create: CreateIssue; projects(): ProjectsView | undefined; move(id: number, to: Status): Promise<boolean>; detail(id: number): Promise<BoardDetail | undefined>; /** 开了或关了详情，外面要重排。 */ picked(): void }
export interface BoardPanel { root: HTMLElement; side: HTMLElement; open(): boolean; close(): void; show(board: Board): void }

export function boardPanel(tools: Tools): BoardPanel {
  const root = tag("section", "lab-board", { "aria-label": "看板" }), side = tag("div", "lab-side-body", { "aria-label": "issue 详情" });
  let board: Board = { issues: [] }, project = "", picked = 0, held: BoardIssue | undefined, drawn = "", asked = "", detail: BoardDetail | undefined, missed = false;

  const move = async (one: BoardIssue, to: Status) => { await tools.move(one.id, to); };
  function pick(id: number): void { picked = id; asked = ""; detail = undefined; missed = false; tools.picked(); draw(); }

  // 创建回执和推来的看板，哪个先到都按真实编号打开，切换项目后也看得到。
  let reveal = 0;
  function refresh(): void {
    const made = reveal && board.issues.find(one => one.id === reveal);
    if (!made) return draw();
    reveal = 0;
    if (project) project = made.project;
    pick(made.id);
    root.querySelector<HTMLElement>(`[data-id="${made.id}"] .lab-card-open`)?.focus();
  }
  const add = tag("button", "ds-btn", { type: "button" }, icon("plus", 14), "新建 Issue");
  add.onclick = () => newIssue(project, tools.projects(), tools.create, id => { reveal = id; refresh(); });

  function card(one: BoardIssue): HTMLElement {
    const open = tag("button", "lab-card-open", { type: "button", ...(one.id === picked ? { "aria-current": "true" } : {}) }, one.title);
    open.onclick = () => pick(one.id === picked ? 0 : one.id);
    const node = tag("article", "lab-card", { draggable: "true", "data-id": String(one.id) },
      tag("div", "lab-card-head", {}, tag("strong", "lab-issue-ref", {}, one.ref), tag("span", "ds-mono-label", {}, one.by)), open,
      note(`${one.project}${one.machine === "本机" ? "" : `（${one.machine}）`}${one.imageCount ? ` · ${one.imageCount} 张图片` : ""}`),
      one.then || (one.status === "triage" && one.after.length) ? note([one.then && THEN[one.then], one.status === "triage" && one.after.length && `等 ${one.after.join("、")}`].filter(Boolean).join("，")) : null,
      one.note && one.status !== "done" && one.status !== "cancelled" ? tag("p", "lab-card-why", { "data-tone": one.status }, one.note) : null);
    node.ondragstart = event => { held = one; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("text/plain", one.ref); setTimeout(() => mark(one)); };
    node.ondragend = () => { held = undefined; mark(); draw(); };
    return node;
  }
  /** 拖着的时候，哪几栏放得下。 */
  function mark(one?: BoardIssue): void {
    for (const node of root.querySelectorAll<HTMLElement>(".lab-column")) {
      if (one && one.status !== node.dataset.status) node.dataset.drop = can(one, node.dataset.status as Status) ? "yes" : "no"; else delete node.dataset.drop;
      delete node.dataset.over;
    }
  }
  function column([id, name, empty]: typeof COLUMNS[number], issues: BoardIssue[]): HTMLElement {
    const list = tag("div", "lab-column-list", {}, ...(issues.length ? issues.map(card) : [note(empty)]));
    const node = tag("section", "lab-column", { "data-status": id, "aria-label": name }, tag("header", "lab-column-head", {}, tag("span", "ds-status-pill", { "data-tone": TONE[id] }, name), tag("span", "ds-mono-label", {}, String(issues.length))), list);
    node.ondragover = event => { if (held && can(held, id)) { event.preventDefault(); node.dataset.over = ""; } };
    node.ondragleave = event => { if (!node.contains(event.relatedTarget as Node | null)) delete node.dataset.over; };
    node.ondrop = event => { event.preventDefault(); if (held && can(held, id)) void move(held, id); };
    return node;
  }
  function filter(): Kid {
    const all = [...new Set(board.issues.map(one => one.project))].sort();
    if (project && !all.includes(project)) project = "";
    if (all.length < 2) return null;
    const choose = tag("select", "", { "aria-label": "只看哪个项目" }, ...["", ...all].map(one => tag("option", "", { value: one, ...(one === project ? { selected: "" } : {}) }, one || "全部项目")));
    choose.onchange = () => { project = choose.value; draw(); };
    return tag("span", "ds-chip-select", {}, project || "全部项目", choose);
  }
  function draw(): void {
    if (held) return; // 拖到一半重画，手里那张就没了
    const text = JSON.stringify([board, project, picked]);
    if (text !== drawn) {
      drawn = text;
      const at = new Map([...root.querySelectorAll<HTMLElement>(".lab-column-list, .lab-columns")].map((node, index) => [index, [node.scrollLeft, node.scrollTop]]));
      const retries = (board.waits ?? []).map(({ agent, name }) => tag("div", "lab-actions", {},
        note(`等 ${name} 额度恢复`), button("现在再试", () => tools.retry(agent), { small: true, title: `按排队顺序再派一个给 ${name}` })));
      const bar = tag("div", "lab-board-bar", {}, filter(), ...retries, tag("span", "spacer"), add);
      const issues = board.issues.filter(one => !project || one.project === project);
      root.replaceChildren(bar, tag("div", "lab-columns", {}, ...COLUMNS.map(one => column(one, issues.filter(issue => issue.status === one[0])))));
      root.querySelectorAll<HTMLElement>(".lab-column-list, .lab-columns").forEach((node, index) => { [node.scrollLeft, node.scrollTop] = at.get(index) ?? [0, 0]; });
    }
    drawSide();
  }
  function drawSide(): void {
    const one = board.issues.find(issue => issue.id === picked);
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
        one.note ? note(one.note) : null, note([`${one.project}${one.machine === "本机" ? "" : `（${one.machine}）`}`, `${one.by} 提的`, one.agent && `点名 ${one.agent}`, one.then && THEN[one.then], one.after.length && `等 ${one.after.join("、")}`].filter(Boolean).join("，")),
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
  return { root, side, open: () => !!picked, close: () => { if (picked) pick(0); }, show(next) { board = next; refresh(); } };
}
