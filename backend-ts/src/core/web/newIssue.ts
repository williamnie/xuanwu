/// <reference lib="dom" />
import { t, machineName } from "./i18n.ts";
import type { ManualIssue } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { icon, note, tag } from "./dom.ts";
import { issueProject } from "./issueProject.ts";
import { uploads } from "./uploads.ts";

export type CreateIssue = (draft: ManualIssue, report: (text: string) => void) => Promise<number | undefined>;

/** 单独挂在看板外，其他人改了看板、推来新快照时，写到一半的表单不动。 */
export function newIssue(filter: string, view: ProjectsView | undefined, create: CreateIssue, created: (id: number) => void): void {
  const field = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);
  const option = (value: string, text: string) => tag("option", "", { value }, text);
  const projects = view?.projects.filter(one => !one.hidden || one.name === filter) ?? [];
  const previous = localStorage.getItem("lab-issue-project");
  const current = filter || projects.find(one => one.name === previous)?.name || projects[0]?.name;
  const path = tag("input", "ds-input", { placeholder: t("pathExample"), maxlength: "1000" });
  const folder = field(t("projectPath"), path);
  const project = issueProject(projects, current, chooseProject);
  if (!project.value && current && /^[~/]/.test(current)) path.value = current;

  const goal = tag("textarea", "", { id: "lab-issue-goal", rows: "5", required: "", maxlength: "20000", placeholder: t("goalHint") });
  const title = tag("input", "ds-input", { maxlength: "200", placeholder: t("titleHint") });
  const agent = tag("select", "ds-input", {}, option("", t("projectDefault")), ...(view?.agents ?? []).map(one => option(one.id, one.name)));
  const machine = tag("select", "ds-input");
  const where = field(t("machine"), machine);
  function chooseProject() {
    folder.hidden = path.disabled = !!project.value;
    path.required = !project.value;
    const selected = projects.find(one => one.name === project.value);
    const choices = (view?.machines ?? []).filter(one => !selected || selected.places.some(place => place.machine === one.name));
    machine.replaceChildren(...selected ? [option("", t("projectDefault"))] : [], ...choices.map(one => option(one.name, machineName(one.name) + (one.online ? "" : t("offlineSuffix")))));
    where.hidden = !choices.length || (choices.length === 1 && (!selected || !!selected.place));
  }
  chooseProject();

  const queue = tag("input", "", { type: "checkbox" });
  const submit = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, t("createIssue"));
  const cancel = tag("button", "ds-btn", { type: "button" }, t("cancel"));
  const close = tag("button", "ds-icon-btn", { type: "button", "aria-label": t("close") }, icon("x", 14));
  const wrong = tag("div", "lab-problem", { role: "alert", hidden: "" });
  const report = (text: string) => { wrong.textContent = text; wrong.hidden = !text; };
  const attach = tag("button", "ds-icon-btn", { type: "button", title: t("attachImages"), "aria-label": t("attachImages") }, icon("paperclip", 14));
  const hint = tag("span", "lab-note", { role: "status" }, t("imageHint"));
  const files = uploads({ imagesOnly: true, report, changed(pending, problem) {
    submit.disabled = pending || !!problem;
    hint.className = problem ? "lab-problem" : "lab-note";
    hint.textContent = problem ? t("removeAndRetry", problem) : pending ? t("uploading") : t("imageHint");
  } });
  attach.onclick = () => files.picker.click();
  const composer = tag("div", "ds-composer lab-composer", {}, files.picks, goal,
    tag("div", "ds-composer-foot", {}, attach, files.picker, hint));
  const form = tag("form", "lab-gate", {},
    tag("header", "lab-row", {}, tag("h1", "lab-row-main", { id: "lab-new-title" }, t("newIssue")), close),
    projects.length ? project.root : null, folder,
    tag("div", "lab-field", {}, tag("label", "ds-mono-label", { for: goal.id }, t("goal")), composer),
    tag("details", "lab-issue-more", {}, tag("summary", "", {}, t("moreOptions")),
      field(t("title"), title), where, view?.agents.length ? field(t("agent"), agent) : null),
    tag("label", "lab-issue-queue", {}, queue, tag("span", "", {}, t("enqueue"), note(t("queueHint")))),
    wrong, tag("footer", "lab-actions", {}, cancel, submit));
  const dialog = tag("dialog", "lab-issue-dialog", { "aria-labelledby": "lab-new-title" }, form);
  dialog.onpaste = event => { if (!form.inert) files.paste(event); };
  dialog.ondragover = event => { if (event.dataTransfer?.types.includes("Files")) event.preventDefault(); };
  dialog.ondrop = event => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (!form.inert) files.add(event.dataTransfer.files);
  };
  cancel.onclick = close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (form.inert) event.preventDefault(); };
  dialog.onclose = () => { files.drop(...files.drafts); dialog.remove(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const chosen = project.value || path.value.trim();
    if (!chosen) { report(t("missingFolder")); path.focus(); return; }
    if (!project.value && !/^[~/]/.test(chosen)) { report(t("invalidFolder")); path.focus(); return; }
    if (!goal.value.trim()) { report(t("missingGoal")); goal.focus(); return; }
    form.inert = submit.disabled = true;
    submit.textContent = t("creating");
    report("");
    try {
      const images = files.drafts.map(draft => draft.id!);
      const id = await create({ project: chosen, goal: goal.value.trim(), title: title.value.trim() || undefined,
        files: images.length ? images : undefined,
        machine: machine.value || undefined, agent: agent.value || undefined, queue: queue.checked }, report);
      if (!id) return;
      if (project.value) try { localStorage.setItem("lab-issue-project", project.value); } catch { /* 记不住偏好也已建好 */ }
      dialog.close();
      created(id);
    } finally {
      form.inert = submit.disabled = false;
      submit.textContent = t("createIssue");
    }
  };
  document.getElementById("app")!.append(dialog);
  dialog.showModal();
  (project.value ? goal : path).focus();
}
