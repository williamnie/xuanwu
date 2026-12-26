/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { Field, ProjectCard, ProjectDetail, ProjectRow, ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, tag } from "./dom.ts";

/** 项目这一页：左边列出来，点开一个在右边改。能不能改由插件定，这里只管摆。 */
const CARD: Array<[Field, string, string]> = [["about", "做什么的", "一句话"], ["aliases", "别名", "别人还怎么叫它，用顿号隔开。打 @ 也能用"], ["envs", "环境和网址", "一行一个"], ["deploy", "怎么上线", "哪个分支、跑什么、谁点。写在这里不等于准它上线"], ["people", "谁负责什么", "不会给 Codex、Claude 看"], ["notes", "要留意的", "例如哪里不许动"]];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

interface Tools { send(body: Record<string, unknown>): Promise<boolean>; detail(id: number): Promise<ProjectDetail | undefined>; /** 开了或关了详情，外面要重排。 */ picked(): void }
export interface ProjectsPanel { root: HTMLElement; side: HTMLElement; open(): boolean; close(): void; show(view: ProjectsView): void }

export function projectsPanel(tools: Tools): ProjectsPanel {
  const root = tag("section", "lab-board", { "aria-label": "项目" }), side = tag("div", "lab-side-body", { "aria-label": "项目详情" });
  let view: ProjectsView = { projects: [], machines: [], agents: [] }, picked = 0, drawn = "", filled = "", card: ProjectCard | undefined, all = false;
  /** 正在改的那一栏。改的时候右边不重画，免得把写到一半的字冲掉。 */
  let editing = "";

  const set = async (one: ProjectRow, change: Record<string, unknown>) => { if (await tools.send({ act: "set", project: one.id, set: change })) { editing = ""; again(); } };
  function again(): void { filled = ""; fill(); }
  function pick(id: number): void { picked = id; editing = ""; card = undefined; filled = ""; tools.picked(); draw(); load(); }
  function choice(label: string, now: string, options: Array<[string, string]>, change: (value: string) => void): HTMLElement {
    const select = tag("select", "", { "aria-label": label }, ...options.map(([value, text]) => tag("option", "", { value, ...(value === now ? { selected: "" } : {}) }, text)));
    select.onchange = () => change(select.value);
    return tag("span", "ds-chip-select", {}, options.find(([value]) => value === now)?.[1] ?? now, select);
  }

  function line(one: ProjectRow): HTMLElement {
    const open = tag("button", "lab-card-open", { type: "button", ...(one.id === picked ? { "aria-current": "true" } : {}) }, one.name);
    open.onclick = () => pick(one.id === picked ? 0 : one.id);
    const where = one.place ? `默认 ${one.place.machine}` : [...new Set(one.places.map(row => row.machine))].join("、") || "没有能用的目录";
    const ask = one.places.length > 1 && !one.place;
    return tag("article", "lab-card lab-project", {}, open, one.aliases.length ? note(`也叫 ${one.aliases.join("、")}`) : null, one.about ? note(one.about) : null,
      note([where, one.agent && [view.agents.find(row => row.id === one.agent)?.name ?? one.agent, one.model, one.effort].filter(Boolean).join(" "), one.hidden && "隐藏了"].filter(Boolean).join("，")),
      ask || one.hints ? tag("p", "lab-card-why", { "data-tone": "needs_user" }, [ask && "有好几份，还没定默认在哪做", one.hints && `${one.hints} 条建议等你看`].filter(Boolean).join("；")) : null);
  }
  function draw(): void {
    const text = JSON.stringify([view, picked, all]);
    if (text !== drawn) {
      drawn = text;
      const at = root.querySelector(".lab-projects")?.scrollTop ?? 0, hidden = view.projects.filter(one => one.hidden).length, list = view.projects.filter(one => all || !one.hidden);
      root.replaceChildren(
        tag("div", "lab-board-bar", {}, ...view.machines.map(one => tag("span", "lab-most", {}, note(`${one.name}${one.online ? "" : "（没连着）"} 同时做`),
          choice(`${one.name} 同时做几个代码活`, String(one.most), Array.from({ length: 8 }, (_, i) => [String(i + 1), `${i + 1} 个`]), count => void tools.send({ act: "most", machine: one.name, count: Number(count) })))),
          tag("span", "spacer"), hidden ? button(all ? "收起隐藏的" : `看隐藏的 ${hidden}`, async () => { all = !all; draw(); }, { small: true }) : null),
        tag("div", "lab-projects", {}, ...(list.length ? list.map(line) : [note("还没有。你在哪个仓库里开过 Codex、Claude，或者玄武在哪派过活，过一分钟就自动出现在这里")])));
      root.querySelector(".lab-projects")!.scrollTop = at;
    }
    fill();
  }

  /** 点“改”以后换成输入框。 */
  function editor(label: string, value: string, rows: number, save: (text: string) => Promise<void>): HTMLElement {
    const box = rows > 1 ? tag("textarea", "ds-textarea", { rows: String(rows), "aria-label": label }) : tag("input", "ds-input", { "aria-label": label });
    box.value = value;
    return tag("div", "lab-field", {}, box, tag("div", "lab-actions", {}, button("保存", () => save(box.value), { icon: "check", small: true }), button("取消", async () => { editing = ""; again(); }, { icon: "x", small: true })));
  }
  const edit = (key: string, text = "改") => button(text, async () => { editing = key; again(); }, { small: true });
  const section = (title: string, ...kids: Kid[]) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...kids);

  function places(one: ProjectRow): HTMLElement {
    return section("在哪", ...(one.places.length ? one.places.map(row => {
      const main = one.place?.machine === row.machine && one.place.path === row.path;
      return tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, row.machine), note(`${row.path}${row.used ? `，${dayText(row.used)}用过` : ""}`)),
        main ? tag("span", "ds-status-pill", { "data-tone": "ok" }, "默认") : button("设为默认", () => set(one, { machine: row.machine, folder: row.path }), { small: true }),
        one.places.length > 1 ? button("去掉", () => tools.send({ act: "drop", project: one.id, machine: row.machine, path: row.path }), { icon: "x", small: true, title: "这一份不用了，以后不再列" }) : null);
    }) : [note("没有能用的目录，可能删了或者挪走了")]),
      one.place && one.places.length > 1 ? tag("div", "lab-actions", {}, button("不定默认", () => set(one, { machine: "none" }), { small: true })) : null,
      one.places.length > 1 && !one.place ? note("有好几份，先定一个默认的。不定的话，派活时玄武会问你") : null);
  }
  function how(one: ProjectRow): HTMLElement {
    const agent = view.agents.find(row => row.id === one.agent), named: Array<[string, string]> = [["", "没定，照平时的"], ...view.agents.map(row => [row.id, row.name] as [string, string])];
    if (one.agent && !agent) named.push([one.agent, one.agent]);
    const efforts: Array<[string, string]> = [["", "想多深照平时的"], ...[...new Set([...EFFORTS, ...(one.effort ? [one.effort] : [])])].map(value => [value, `想多深 ${value}`] as [string, string])];
    return section("怎么干", tag("div", "lab-actions", {}, choice("默认派给谁", one.agent ?? "", named, value => void set(one, { agent: value || "none" })),
      one.agent && agent?.models !== false ? choice("想多深", one.effort ?? "", efforts, value => void set(one, { effort: value || "none" })) : null),
      !one.agent ? note("定了 AI 才能定模型") : agent?.models === false ? note(`${agent.name} 用什么模型要在它自己那里定`)
        : editing === "model" ? editor("用什么模型", one.model ?? "", 1, text => set(one, { model: text.trim() || "none" })) : tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, note(`模型：${one.model ?? "照平时的"}`)), edit("model")));
  }
  function entry(one: ProjectRow, [key, title, hint]: typeof CARD[number]): HTMLElement {
    const has = card?.[key];
    if (editing === key) return section(title, note(hint), editor(title, has?.text ?? "", key === "about" || key === "aliases" ? 2 : 5, text => set(one, { [key]: text })));
    return section(title, has?.text ? prose(has.text) : note(`还空着。${hint}`), has?.text ? note(has.by === "主人" ? "你写的，玄武改不了，只能提建议" : `玄武记的，来自 ${has.from}，${dayText(has.at)} ${clockText(has.at)}`) : null, tag("div", "lab-actions", {}, edit(key, has?.text ? "改" : "写")),
      has?.hint ? tag("div", "lab-hint", {}, note(`玄武想改成（来自 ${has.hint.from}）：`), prose(has.hint.text), tag("div", "lab-actions", {},
        button("用这个", () => tools.send({ act: "hint", project: one.id, field: key, take: true }), { icon: "check", small: true }), button("不要", () => tools.send({ act: "hint", project: one.id, field: key, take: false }), { icon: "x", small: true }))) : null);
  }
  function fill(): void {
    const one = view.projects.find(row => row.id === picked);
    if (!one) { if (picked) { picked = 0; tools.picked(); } return; }
    const text = JSON.stringify([one, view.agents, editing, card]);
    // 写到一半别冲掉。
    if (text === filled || (editing && filled)) return;
    filled = text;
    const shut = tag("button", "ds-icon-btn", { type: "button", "aria-label": "收起详情" }, icon("x", 14));
    shut.onclick = () => pick(0);
    side.replaceChildren(
      tag("section", "lab-section", {}, tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, one.name), one.remote ? note(one.remote) : null), shut),
        editing === "name" ? editor("改名", one.name, 1, value => set(one, { new_name: value.trim() })) : tag("div", "lab-actions", {}, edit("name", "改名"),
          button(one.hidden ? "重新列出来" : "隐藏", () => set(one, { hidden: !one.hidden }), { small: true, title: "隐藏以后不在名单里，记的东西留着" }),
          button("让玄武起草名片", () => tools.send({ act: "draft", project: one.id }), { small: true, title: "它去翻说明和部署脚本，写好了出现在下面" }))),
      places(one), how(one), ...(card ? CARD.map(row => entry(one, row)) : [note("正在拿名片…")]));
  }
  let asking = 0;
  /** 名片点开才拿，变了再拿。 */
  function load(): void {
    const id = picked, turn = ++asking;
    if (id) void tools.detail(id).then(got => { if (got && turn === asking && id === picked) { card = got.card; fill(); } });
  }
  return { root, side, open: () => !!picked, close: () => { if (picked) pick(0); }, show(next) { const fresh = JSON.stringify(next) !== JSON.stringify(view) || (picked && !card); view = next; draw(); if (fresh) load(); } };
}
