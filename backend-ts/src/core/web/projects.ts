/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { t, zh, locale, machineName } from "./i18n.ts";
import type { Field, ProjectCard, ProjectDetail, ProjectRow, ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, tag } from "./dom.ts";
import { releaseSettings } from "./releaseSettings.ts";

/** 项目资料和设置共用原有的编辑与授权操作。 */
const fields = (): Array<[Field, string, string]> => [["about", t("aboutProject"), t("shortDescription")], ["aliases", t("aliasNames"), t("aliasHint")], ["envs", t("environments"), t("perLine")], ["deploy", t("deployment"), t("deploymentHint")], ["people", t("people"), t("privateNote")], ["notes", t("notes"), t("notesHint")]];

export interface ProjectTools {
  send(body: Record<string, unknown>): Promise<boolean>;
  detail(id: number): Promise<ProjectDetail | undefined>;
  release(body: Record<string, unknown>): Promise<Record<string, unknown> | undefined>;
}

export function projectEditor(tools: ProjectTools) {
  const profile = tag("div", "lab-profile"), settings = tag("div", "lab-profile");
  let view: ProjectsView, picked = 0, filled = "", card: ProjectCard | undefined;
  let editing = "", failed = false;
  let release: HTMLElement | undefined;

  const set = async (one: ProjectRow, change: Record<string, unknown>) => {
    const key = editing;
    if (await tools.send({ act: "set", project: one.id, set: change }) && picked === one.id && key === editing) {
      editing = "";
      again();
    }
  };
  function again(): void { filled = ""; fill(); }
  /** 点“改”以后换成输入框。 */
  function editor(label: string, value: string, rows: number, save: (text: string) => Promise<void>): HTMLElement {
    const box = rows > 1 ? tag("textarea", "ds-textarea", { rows: String(rows), "aria-label": label }) : tag("input", "ds-input", { "aria-label": label });
    box.value = value;
    return tag("div", "lab-field", {}, box, tag("div", "lab-actions", {}, button(t("save"), () => save(box.value), { icon: "check", small: true }), button(t("cancel"), async () => { editing = ""; again(); }, { icon: "x", small: true })));
  }
  const edit = (key: string, text = t("edit")) => button(text, async () => {
    editing = key;
    again();
    const box = (key === "name" ? settings : profile).querySelector<HTMLElement>(".lab-field > .ds-input, .lab-field > textarea");
    box?.focus();
  }, { small: true });
  const section = (title: string, ...kids: Kid[]) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...kids);

  function places(one: ProjectRow): HTMLElement {
    return section(t("registeredFolders"), ...(one.places.length ? one.places.map(row => {
      const main = one.place?.machine === row.machine && one.place.path === row.path;
      return tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, machineName(row.machine)), note(`${row.path}${row.used ? t("usedDay", dayText(row.used)) : ""}`)),
        main ? tag("span", "ds-status-pill", { "data-tone": "ok" }, t("defaultLabel")) : null,
        one.places.length > 1 && !main ? button(t("remove"), () => tools.send({ act: "drop", project: one.id, machine: row.machine, path: row.path }), { icon: "x", small: true, title: t("removeFolder") }) : null);
    }) : [note(t("missingLocation"))]),
      one.places.length > 1 && !one.place ? note(t("chooseDefault")) : null);
  }
  function entry(one: ProjectRow, [key, title, hint]: [Field, string, string]): HTMLElement {
    const has = card?.[key];
    if (editing === key) return section(title, note(hint), editor(title, has?.text ?? "", key === "about" || key === "aliases" ? 2 : 5, text => set(one, { [key]: text })));
    return section(title, has?.text ? prose(has.text) : null, has?.text ? note(has.by === zh.owner ? t("ownerField") : t("recordedBy", has.from, dayText(has.at), clockText(has.at))) : null, tag("div", "lab-actions", {}, edit(key, has?.text ? t("edit") : t("write"))),
      has?.hint ? tag("div", "lab-hint", {}, note(t("suggestion", has.hint.from)), prose(has.hint.text), tag("div", "lab-actions", {},
        button(t("accept"), () => tools.send({ act: "hint", project: one.id, field: key, take: true }), { icon: "check", small: true }), button(t("reject"), () => tools.send({ act: "hint", project: one.id, field: key, take: false }), { icon: "x", small: true }))) : null);
  }
  function fill() {
    const one = view.projects.find(row => row.id === picked);
    if (!one) return;
    const text = locale() + JSON.stringify([one, view.agents, editing, card, !!release, failed]);
    if (text === filled || (editing && filled.startsWith(locale()) && !profile.hasAttribute("aria-busy"))) return;
    if (card || failed) profile.removeAttribute("aria-busy"); else profile.setAttribute("aria-busy", "true");
    const active = editing === "name" ? settings : profile;
    const selector = ".lab-field > input, .lab-field > textarea";
    const draft = editing && filled ? active.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)?.value : undefined;
    filled = text;
    settings.replaceChildren(
      section(t("spaceManage"), editing === "name" ? editor(t("rename"), one.name, 1, value => set(one, { new_name: value.trim() }))
        : tag("div", "lab-actions", {}, edit("name", t("rename")),
          button(one.hidden ? t("showAgain") : t("hide"), () => set(one, { hidden: !one.hidden }), { small: true, title: t("hideHint") }))),
      ...(one.places.length === 1 ? [] : [places(one)]), ...(release ? [release] : []));
    profile.replaceChildren(tag("div", "lab-actions", {}, tag("h2", "", {}, t("spaceProfile")),
      button(t("draftProfile"), () => tools.send({ act: "draft", project: one.id }), { small: true, title: t("draftHint") })),
      ...(card ? fields().map(row => entry(one, row)) : failed ? [] : [note(t("loadingProfile"))]));
    if (draft !== undefined) {
      const box = active.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
      if (box) box.value = draft;
    }
  }
  return { profile, settings, show(next: ProjectsView, id: number, detail: ProjectDetail | undefined, missed: boolean) {
    if (id !== picked) { picked = id; editing = filled = ""; release = undefined; }
    view = next;
    card = detail?.card;
    failed = missed;
    if (!release && detail?.releaseProfiles) release = releaseSettings(id, detail.releaseProfiles, tools.release);
    fill();
  } };
}
