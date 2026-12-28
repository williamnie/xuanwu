/// <reference lib="dom" />
import type { ProjectsView } from "../packages/projects/projects.ts";
import { agentFields } from "./executionDefaults.ts";
import { icon, note, tag } from "./dom.ts";
import { machineName, t } from "./i18n.ts";

export type AddProject = (draft: { machine: string; folder: string; name: string; defaults?: Record<string, string | boolean> }, report: (text: string) => void) => Promise<number | undefined>;

/** 单独挂载，后台更新名单时保留填写的目录和选中的电脑。 */
export function addProject(view: ProjectsView, real: boolean, submit: AddProject, added: (id: number) => void) {
  const field = (title: string, input: HTMLElement) => tag("label", "lab-field", {}, tag("span", "", {}, title), input);
  const device = tag("select", "ds-input", { required: "" }, ...view.machines.map(one =>
    tag("option", "", { value: one.name, ...(!one.online ? { disabled: "" } : {}) }, machineName(one.name) + (one.online ? "" : t("offlineSuffix")))));
  const path = tag("input", "ds-input", { required: "", maxlength: "1000", placeholder: t("pathExample"), spellcheck: "false", autocomplete: "off" });
  const name = tag("input", "ds-input", { maxlength: "40", placeholder: t("projectNameHint"), autocomplete: "off" });
  const about = tag("input", "ds-input", { name: "about", maxlength: "160", placeholder: t("shortDescription") });
  const aliases = tag("input", "ds-input", { name: "aliases", maxlength: "400", placeholder: t("aliasHint") });
  const makeDefault = tag("input", "", { type: "checkbox", name: "makeDefault" });
  const agents = agentFields(view, () => device.value);
  device.onchange = agents.refresh;
  const options = tag("details", "lab-add-options", {},
    tag("summary", "", {}, icon("chevron-right", 13), t("moreProjectOptions")),
    tag("label", "lab-pin-folder", {}, makeDefault, t("useProjectFolder")),
    agents.root, tag("div", "lab-default-grid", {}, field(t("aboutProject"), about), field(t("aliasNames"), aliases)));
  const cancel = tag("button", "ds-btn", { type: "button" }, t("cancel"));
  const save = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, t("addProject"));
  const close = tag("button", "ds-icon-btn", { type: "button", "aria-label": t("close") }, icon("x", 14));
  const error = tag("p", "lab-problem", { role: "alert", hidden: "" });
  const form = tag("form", "lab-gate lab-add-project", {},
    tag("header", "lab-row", {}, tag("h1", "lab-row-main", { id: "lab-add-project-title" }, t("addProject")), close),
    field(t("machine"), device), field(t("projectPath"), path), note(t(real ? "projectFolderHint" : "projectTrialHint")),
    field(t("projectOptionalName"), name), options, error, tag("footer", "lab-actions", {}, cancel, save));
  const dialog = tag("dialog", "lab-issue-dialog", { "aria-labelledby": "lab-add-project-title" }, form);
  cancel.onclick = close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.oncancel = event => { if (form.inert) event.preventDefault(); };
  const report = (text: string) => { error.textContent = text; error.hidden = !text; };
  form.onsubmit = async event => {
    event.preventDefault();
    if (form.inert) return;
    const folder = path.value.trim();
    if (!folder || !/^(?:~)?\//.test(folder)) {
      report(t(folder ? "invalidFolder" : "missingFolder"));
      path.focus();
      return;
    }
    if (!agents.valid()) { options.open = true; report(t("agentNotHere")); return; }
    const defaults: Record<string, string | boolean> = agents.patch();
    if (about.value.trim()) defaults.about = about.value.trim();
    if (aliases.value.trim()) defaults.aliases = aliases.value.trim();
    if (makeDefault.checked) defaults.makeDefault = true;
    report("");
    form.inert = true;
    save.textContent = t("addingProject");
    try {
      const id = await submit({ machine: device.value, folder, name: name.value.trim(), ...(Object.keys(defaults).length && { defaults }) }, report);
      if (id && dialog.open) {
        dialog.close();
        added(id);
      }
    } finally {
      form.inert = false;
      save.textContent = t("addProject");
    }
  };
  document.getElementById("app")!.append(dialog);
  dialog.showModal();
  path.focus();
}
