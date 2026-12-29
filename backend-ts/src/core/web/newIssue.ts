/// <reference lib="dom" />
import { t, machineName } from "./i18n.ts";
import type { ManualIssue } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { icon, note, tag } from "./dom.ts";
import { issueProject } from "./issueProject.ts";
import { uploads } from "./uploads.ts";

export type CreateIssue = (draft: ManualIssue, report: (text: string) => void) => Promise<number | undefined>;

export interface IssueDraft {
  projectId?: number; path: string; goal: string; title: string; agent: string; machine: string;
  queue: boolean; expanded: boolean; images: { id: string; name: string }[]; incomplete: boolean;
}

export interface IssueDraftSlot {
  value?: IssueDraft;
  save(value?: IssueDraft): void;
  discard: string;
  missingImages: string;
  changedTarget: string;
  preferenceKey: string;
}

/** 单独挂在看板外，其他人改了看板、推来新快照时，写到一半的表单不动。 */
export function newIssue(filter: string, view: ProjectsView | undefined, create: CreateIssue, created: (id: number) => void, slot?: IssueDraftSlot): void {
  const field = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);
  const option = (value: string, text: string) => tag("option", "", { value }, text);
  const projects = view?.projects.filter(one => !one.hidden || one.name === filter) ?? [];
  const preferenceKey = slot?.preferenceKey ?? "lab-issue-project";
  let previous: string | null = null;
  try { previous = localStorage.getItem(preferenceKey); } catch { /* 隐私模式不记偏好。 */ }
  const draft = slot?.value;
  const current = draft ? projects.find(one => one.id === draft.projectId)?.name : filter || projects.find(one => one.name === previous)?.name || projects[0]?.name;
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
  const cancel = tag("button", "ds-btn", { type: "button" }, slot?.discard ?? t("cancel"));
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
  const more = tag("details", "lab-issue-more", {}, tag("summary", "", {}, t("moreOptions")),
    field(t("title"), title), where, view?.agents.length ? field(t("agent"), agent) : null);
  const form = tag("form", "lab-gate", {},
    tag("header", "lab-row", {}, tag("h1", "lab-row-main", { id: "lab-new-title" }, t("newIssue")), close),
    projects.length ? project.root : null, folder,
    tag("div", "lab-field", {}, tag("label", "ds-mono-label", { for: goal.id }, t("goal")), composer),
    more,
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
  if (draft && slot) {
    goal.value = draft.goal;
    title.value = draft.title;
    path.value = draft.path;
    more.open = draft.expanded;
    for (const image of draft.images) files.reuse({ ...image, kind: "image" });
    const changed = (draft.projectId != null && !current) ||
      (draft.machine && ![...machine.options].some(o => o.value === draft.machine)) ||
      (draft.agent && ![...agent.options].some(o => o.value === draft.agent));
    if (!changed) {
      if (draft.machine) machine.value = draft.machine;
      if (draft.agent) agent.value = draft.agent;
      queue.checked = draft.queue && !draft.incomplete;
    }
    report([changed && slot.changedTarget, draft.incomplete && slot.missingImages].filter(Boolean).join(" "));
  }
  function keep() {
    if (!slot) return;
    const items = files.drafts;
    const images = items.flatMap(({ id, name }) => id ? [{ id, name }] : []);
    const projectId = projects.find(one => one.name === project.value)?.id;
    slot.save(goal.value || title.value || path.value || items.length ? {
      projectId, path: project.value ? "" : path.value, goal: goal.value, title: title.value,
      agent: agent.value, machine: machine.value, queue: queue.checked, expanded: more.open,
      images, incomplete: images.length !== items.length,
    } : undefined);
  }
  cancel.onclick = () => { slot?.save(); dialog.close(); };
  close.onclick = () => { keep(); dialog.close(); };
  dialog.oncancel = event => { if (form.inert) event.preventDefault(); else keep(); };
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
      slot?.save();
      if (project.value) try { localStorage.setItem(preferenceKey, project.value); } catch { /* 记不住偏好也已建好 */ }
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
