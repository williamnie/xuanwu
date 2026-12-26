/// <reference lib="dom" />
import type { ManualIssue } from "../packages/issues/issues.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { icon, note, tag } from "./dom.ts";
import { uploads } from "./uploads.ts";

export type CreateIssue = (draft: ManualIssue, report: (text: string) => void) => Promise<number | undefined>;

/** 单独挂在看板外，其他人改了看板、推来新快照时，写到一半的表单不动。 */
export function newIssue(filter: string, view: ProjectsView | undefined, create: CreateIssue, created: (id: number) => void): void {
  const field = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);
  const option = (value: string, text: string) => tag("option", "", { value }, text);
  const projects = view?.projects.filter(one => !one.hidden || one.name === filter) ?? [];
  const project = tag("select", "ds-input", {}, ...projects.map(one => option(one.name, one.name)), option("", "手动填写目录"));
  const previous = localStorage.getItem("lab-issue-project");
  const current = filter || projects.find(one => one.name === previous)?.name || projects[0]?.name;
  const path = tag("input", "ds-input", { placeholder: "例如 ~/代码/网站 或 /srv/site", maxlength: "1000" });
  const folder = field("项目目录", path);
  if (current && projects.some(one => one.name === current)) project.value = current;
  else if (current) { project.value = ""; if (/^[~/]/.test(current)) path.value = current; }

  const goal = tag("textarea", "ds-textarea", { rows: "6", required: "", maxlength: "20000", placeholder: "要做什么，怎样算完成？例如，刷新消息页后，同一条消息只显示一次。" });
  const title = tag("input", "ds-input", { maxlength: "200", placeholder: "留空时取描述的第一行" });
  const agent = tag("select", "ds-input", {}, option("", "跟随项目设置"), ...(view?.agents ?? []).map(one => option(one.id, one.name)));
  const machine = tag("select", "ds-input");
  const where = field("执行电脑", machine);
  function chooseProject() {
    folder.hidden = path.disabled = !!project.value;
    path.required = !project.value;
    const selected = projects.find(one => one.name === project.value);
    const choices = (view?.machines ?? []).filter(one => !selected || selected.places.some(place => place.machine === one.name));
    machine.replaceChildren(...selected ? [option("", "跟随项目设置")] : [], ...choices.map(one => option(one.name, one.name + (one.online ? "" : "（离线）"))));
    where.hidden = !choices.length || (choices.length === 1 && (!selected || !!selected.place));
  }
  project.onchange = chooseProject;
  chooseProject();

  const queue = tag("input", "", { type: "checkbox" });
  const submit = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, "创建 Issue");
  const cancel = tag("button", "ds-btn", { type: "button" }, "取消");
  const close = tag("button", "ds-icon-btn", { type: "button", "aria-label": "关闭" }, icon("x", 14));
  const wrong = tag("div", "lab-problem", { role: "alert", hidden: "" });
  const report = (text: string) => { wrong.textContent = text; wrong.hidden = !text; };
  const attach = tag("button", "ds-btn ds-btn--sm", { type: "button" }, icon("paperclip", 13), "添加图片");
  const hint = tag("span", "lab-note", { role: "status" }, "可直接粘贴或拖入，最多 10 张");
  const files = uploads({ imagesOnly: true, report, changed(pending, problem) {
    submit.disabled = pending || !!problem;
    hint.className = problem ? "lab-problem" : "lab-note";
    hint.textContent = problem ? `${problem}，请移除后重试` : pending ? "正在上传图片…" : "可直接粘贴或拖入，最多 10 张";
  } });
  attach.onclick = () => files.picker.click();
  const form = tag("form", "lab-gate", {},
    tag("header", "lab-row", {}, tag("h1", "lab-row-main", { id: "lab-new-title" }, "新建 Issue"), close),
    projects.length ? field("项目", project) : null, folder, field("目标与验收标准", goal),
    tag("div", "lab-issue-images", {}, attach, files.picker, hint), files.picks,
    tag("details", "lab-issue-more", {}, tag("summary", "", {}, "更多选项"),
      field("标题（可选）", title), where, view?.agents.length ? field("执行助手", agent) : null),
    tag("label", "lab-issue-queue", {}, queue, tag("span", "", {}, "加入执行队列", note("默认放在待定。勾选后，轮到它就会开始。"))),
    wrong, tag("footer", "lab-actions", {}, cancel, submit));
  const dialog = tag("dialog", "lab-issue-dialog", { "aria-labelledby": "lab-new-title" }, form);
  dialog.onpaste = event => { if (!form.inert) files.paste(event); };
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
    if (!chosen) { report("请填写项目目录"); path.focus(); return; }
    if (!project.value && !/^[~/]/.test(chosen)) { report("目录要从 ~ 或 / 开头"); path.focus(); return; }
    if (!goal.value.trim()) { report("请写下要做的事和验收标准"); goal.focus(); return; }
    form.inert = submit.disabled = true;
    submit.textContent = "创建中…";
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
      submit.textContent = "创建 Issue";
    }
  };
  document.getElementById("app")!.append(dialog);
  dialog.showModal();
  (project.value ? goal : path).focus();
}
