/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh, locale, machineName } from "./i18n.ts";
import type { Field, ProjectCard, ProjectDetail, ProjectRow, ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, tag } from "./dom.ts";
import { releaseSettings } from "./releaseSettings.ts";
import type { ReleaseProfile } from "../packages/delivery/effectTypes.ts";

/** 项目这一页：左边列出来，点开一个在右边改。能不能改由插件定，这里只管摆。 */
const fields = (): Array<[Field, string, string]> => [["about", t("aboutProject"), t("shortDescription")], ["aliases", t("aliasNames"), t("aliasHint")], ["envs", t("environments"), t("perLine")], ["deploy", t("deployment"), t("deploymentHint")], ["people", t("people"), t("privateNote")], ["notes", t("notes"), t("notesHint")]];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

interface Tools { send(body: Record<string, unknown>): Promise<boolean>; detail(id: number): Promise<ProjectDetail | undefined>; release?(body: Record<string, unknown>): Promise<Record<string, unknown> | undefined>; go(id: number): void; /** 开了或关了详情，外面要重排。 */ picked(): void }
export interface ProjectsPanel { root: HTMLElement; side: HTMLElement; open(): boolean; close(): void; show(view: ProjectsView, item: string): void }

export function projectsPanel(tools: Tools): ProjectsPanel {
  const root = tag("section", "lab-board", { "aria-label": t("projects") }), side = tag("div", "lab-side-body", { "aria-label": t("projectDetails") });
  let view: ProjectsView = { projects: [], machines: [], agents: [] }, picked = 0, drawn = "", filled = "", card: ProjectCard | undefined, all = false;
  /** 正在改的那一栏。改的时候右边不重画，免得把写到一半的字冲掉。 */
  let editing = "";
  let release: HTMLElement | undefined, profiles: ReleaseProfile[] | undefined;

  const set = async (one: ProjectRow, change: Record<string, unknown>) => { if (await tools.send({ act: "set", project: one.id, set: change })) { editing = ""; again(); } };
  function again(): void { filled = ""; fill(); }
  function pick(id: number): void { picked = id; editing = ""; card = undefined; release = profiles = undefined; filled = ""; tools.picked(); draw(); load(); }
  function choice(label: string, now: string, options: Array<[string, string]>, change: (value: string) => void): HTMLElement {
    const select = tag("select", "", { "aria-label": label }, ...options.map(([value, text]) => tag("option", "", { value, ...(value === now ? { selected: "" } : {}) }, text)));
    select.onchange = () => change(select.value);
    return tag("span", "ds-chip-select", {}, options.find(([value]) => value === now)?.[1] ?? now, select);
  }

  function line(one: ProjectRow): HTMLElement {
    const open = tag("button", "lab-card-open", { type: "button", ...(one.id === picked ? { "aria-current": "true" } : {}) }, one.name);
    open.onclick = () => tools.go(one.id === picked ? 0 : one.id);
    const where = one.place ? t("defaultMachine", machineName(one.place.machine)) : [...new Set(one.places.map(row => machineName(row.machine)))].join(t("listSeparator")) || t("noFolder");
    const ask = one.places.length > 1 && !one.place;
    return tag("article", "lab-card lab-project", {}, open, one.aliases.length ? note(t("aliases", one.aliases.join(t("listSeparator")))) : null, one.about ? note(one.about) : null,
      note([where, one.agent && [view.agents.find(row => row.id === one.agent)?.name ?? one.agent, one.model, one.effort, one.speed].filter(Boolean).join(" "), one.hidden && t("hidden")].filter(Boolean).join(t("comma"))),
      ask || one.hints ? tag("p", "lab-card-why", { "data-tone": "needs_user" }, [ask && t("ambiguous"), one.hints && t("suggestions", one.hints)].filter(Boolean).join(t("separator"))) : null);
  }
  function draw(): void {
    root.ariaLabel = t("projects");
    side.ariaLabel = t("projectDetails");
    const text = JSON.stringify([locale(), view, picked, all]);
    if (text !== drawn) {
      drawn = text;
      const at = root.querySelector(".lab-projects")?.scrollTop ?? 0, hidden = view.projects.filter(one => one.hidden).length, list = view.projects.filter(one => all || !one.hidden);
      root.replaceChildren(
        tag("div", "lab-board-bar", {}, ...view.machines.map(one => tag("span", "lab-most", {}, note(t("parallelJobs", machineName(one.name), one.online ? "" : t("notOnline"))),
          choice(t("parallelLimit", machineName(one.name)), String(one.most), Array.from({ length: 8 }, (_, i) => [String(i + 1), t("jobCount", i + 1)]), count => void tools.send({ act: "most", machine: one.name, count: Number(count) })))),
          tag("span", "spacer"), hidden ? button(all ? t("hideHidden") : t("showHidden", hidden), async () => { all = !all; draw(); }, { small: true }) : null),
        tag("div", "lab-projects", {}, ...(list.length ? list.map(line) : [note(t("noProjects"))])));
      root.querySelector(".lab-projects")!.scrollTop = at;
    }
    fill();
  }

  /** 点“改”以后换成输入框。 */
  function editor(label: string, value: string, rows: number, save: (text: string) => Promise<void>): HTMLElement {
    const box = rows > 1 ? tag("textarea", "ds-textarea", { rows: String(rows), "aria-label": label }) : tag("input", "ds-input", { "aria-label": label });
    box.value = value;
    return tag("div", "lab-field", {}, box, tag("div", "lab-actions", {}, button(t("save"), () => save(box.value), { icon: "check", small: true }), button(t("cancel"), async () => { editing = ""; again(); }, { icon: "x", small: true })));
  }
  const edit = (key: string, text = t("edit")) => button(text, async () => { editing = key; again(); }, { small: true });
  const section = (title: string, ...kids: Kid[]) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...kids);

  function places(one: ProjectRow): HTMLElement {
    return section(t("locations"), ...(one.places.length ? one.places.map(row => {
      const main = one.place?.machine === row.machine && one.place.path === row.path;
      return tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, machineName(row.machine)), note(`${row.path}${row.used ? t("usedDay", dayText(row.used)) : ""}`)),
        main ? tag("span", "ds-status-pill", { "data-tone": "ok" }, t("defaultLabel")) : button(t("makeDefault"), () => set(one, { machine: row.machine, folder: row.path }), { small: true }),
        one.places.length > 1 ? button(t("remove"), () => tools.send({ act: "drop", project: one.id, machine: row.machine, path: row.path }), { icon: "x", small: true, title: t("removeFolder") }) : null);
    }) : [note(t("missingLocation"))]),
      one.place && one.places.length > 1 ? tag("div", "lab-actions", {}, button(t("clearDefault"), () => set(one, { machine: "none" }), { small: true })) : null,
      one.places.length > 1 && !one.place ? note(t("chooseDefault")) : null);
  }
  function how(one: ProjectRow): HTMLElement {
    const agent = view.agents.find(row => row.id === one.agent), named: Array<[string, string]> = [["", t("defaultAgent")], ...view.agents.map(row => [row.id, row.name] as [string, string])];
    if (one.agent && !agent) named.push([one.agent, one.agent]);
    const efforts: Array<[string, string]> = [["", t("defaultEffort")], ...[...new Set([...EFFORTS, ...(one.effort ? [one.effort] : [])])].map(value => [value, t("effortLevel", value)] as [string, string])];
    return section(t("execution"), tag("div", "lab-actions", {}, choice(t("chooseAgent"), one.agent ?? "", named, value => void set(one, { agent: value || "none" })),
      one.agent && agent?.models !== false ? choice(t("effort"), one.effort ?? "", efforts, value => void set(one, { effort: value || "none" })) : null,
      one.agent === "codex" ? choice(t("speed"), one.speed ?? "", [["", t("defaultSpeed")], ["fast", t("fastSpeed")], ["standard", t("standardSpeed")]], value => void set(one, { speed: value || "none" })) : null),
      !one.agent ? note(t("agentFirst")) : agent?.models === false ? note(t("agentSettings", agent.name))
        : editing === "model" ? editor(t("modelName"), one.model ?? "", 1, text => set(one, { model: text.trim() || "none" })) : tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, note(t("modelLabel", one.model ?? t("defaultValue")))), edit("model")));
  }
  function entry(one: ProjectRow, [key, title, hint]: [Field, string, string]): HTMLElement {
    const has = card?.[key];
    if (editing === key) return section(title, note(hint), editor(title, has?.text ?? "", key === "about" || key === "aliases" ? 2 : 5, text => set(one, { [key]: text })));
    return section(title, has?.text ? prose(has.text) : null, has?.text ? note(has.by === zh.owner ? t("ownerField") : t("recordedBy", has.from, dayText(has.at), clockText(has.at))) : null, tag("div", "lab-actions", {}, edit(key, has?.text ? t("edit") : t("write"))),
      has?.hint ? tag("div", "lab-hint", {}, note(t("suggestion", has.hint.from)), prose(has.hint.text), tag("div", "lab-actions", {},
        button(t("accept"), () => tools.send({ act: "hint", project: one.id, field: key, take: true }), { icon: "check", small: true }), button(t("reject"), () => tools.send({ act: "hint", project: one.id, field: key, take: false }), { icon: "x", small: true }))) : null);
  }
  function fill(): void {
    const one = view.projects.find(row => row.id === picked);
    if (!one) { if (picked) { picked = 0; tools.picked(); } return; }
    const text = locale() + JSON.stringify([one, view.agents, editing, card, profiles]);
    // 切语言时保留未保存的输入；同语言的快照不打断编辑。
    if (text === filled || (editing && filled.startsWith(locale()))) return;
    const draft = editing && filled ? side.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")?.value : undefined;
    filled = text;
    const shut = tag("button", "ds-icon-btn", { type: "button", "aria-label": t("closeDetails") }, icon("x", 14));
    shut.onclick = () => tools.go(0);
    side.replaceChildren(
      tag("section", "lab-section", {}, tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, one.name), one.remote ? note(one.remote) : null), shut),
        editing === "name" ? editor(t("rename"), one.name, 1, value => set(one, { new_name: value.trim() })) : tag("div", "lab-actions", {}, edit("name", t("rename")),
          button(one.hidden ? t("showAgain") : t("hide"), () => set(one, { hidden: !one.hidden }), { small: true, title: t("hideHint") }),
          button(t("draftProfile"), () => tools.send({ act: "draft", project: one.id }), { small: true, title: t("draftHint") }))),
      places(one), how(one), ...(release ? [release] : []), ...(card ? fields().map(row => entry(one, row)) : [note(t("loadingProfile"))]));
    if (draft !== undefined) {
      const box = side.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
      if (box) box.value = draft;
    }
  }
  let asking = 0;
  /** 名片点开才拿，变了再拿。 */
  function load(): void {
    const id = picked, turn = ++asking;
    if (id) void tools.detail(id).then(got => { if (got && turn === asking && id === picked) {
      card = got.card; profiles = got.releaseProfiles;
      if (!release && profiles && tools.release) release = releaseSettings(id, profiles, tools.release);
      fill();
    } });
  }
  return { root, side, open: () => !!picked, close: () => { if (picked) tools.go(0); }, show(next, item) {
    const fresh = JSON.stringify(next) !== JSON.stringify(view) || (picked && !card);
    view = next;
    const id = next.projects.find(one => String(one.id) === item)?.id ?? 0;
    if (id !== picked) return pick(id);
    draw();
    if (fresh) load();
  } };
}
