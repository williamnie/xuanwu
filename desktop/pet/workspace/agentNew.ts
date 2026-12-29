import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { modelId } from "../../../backend-ts/src/app/sessionReplySettings.ts";
import { icon, note, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { currentLanguage, localize, machineName, t } from "../../../backend-ts/src/core/web/i18n.ts";
import { submitOnEnter } from "./agentConversation.ts";
import { agentName } from "./agentList.ts";
import { chooseStart, directDraft, matchingTargets, type StartGroup, type StartSelection } from "./agentStart.ts";
import { ask, item } from "./client.ts";
import { action, spacer, type Go } from "./views.ts";

const ui = (zh: string, en: string) => currentLanguage() === "zh" ? zh : en;
export const newSessionLabel = () => ui("新建会话", "New session");
const customId = ":custom";
function picker(label: () => string) {
  const select = tag("select", "ds-input");
  const caption = tag("span", "ds-mono-label");
  localize(() => { caption.textContent = select.ariaLabel = label(); });
  return { select, field: tag("div", "lab-field", {}, caption, select) };
}

function fill(select: HTMLSelectElement, rows: [string, string][], value: string) {
  select.replaceChildren(...rows.map(([id, label]) => new Option(label, id)));
  select.value = value;
}

type Draft = ReturnType<typeof directDraft> & {
  text: string; choice?: StartSelection; sending?: boolean; error?: string;
};

export function agentNew(go: Go) {
  const computer = picker(() => ui("电脑", "Computer"));
  const project = picker(() => ui("项目", "Project"));
  const agent = picker(() => "Agent");
  const model = picker(() => ui("模型", "Model"));
  const fields = tag("div", "agent-new-fields", {}, computer.field, project.field, agent.field, model.field);
  const custom = tag("input", "ds-input", { maxlength: "100", spellcheck: "false", autocomplete: "off", hidden: "" });
  const path = tag("span", "cut");
  const directory = tag("div", "line agent-context", {}, icon("folder", 14), path);
  const input = tag("textarea", "ds-input", { rows: "4", maxlength: "4000" });
  const send = tag("button", "ds-btn ds-btn--sm", { type: "button" }, icon("arrow-up", 16));
  const status = tag("span", "cut", { role: "status" });
  const error = note("");
  error.setAttribute("role", "alert");
  const card = tag("div", "agent-compose", {}, input, error, tag("div", "line agent-compose-tools", {}, status, spacer(), send));
  const heading = tag("h1");
  const message = note("");
  message.setAttribute("role", "status");
  const retry = action("", () => void open(group));
  const projects = action("", () => go("projects"));
  const notice = tag("div", "line agent-new-notice", {}, message, retry, projects);
  const root = tag("section", "agent-new agent-scroll", { hidden: "" },
    tag("div", "agent-foot", {}, heading, fields, custom, notice, card, directory));

  const drafts = new Map<string, Draft>();
  let group: StartGroup | undefined, data: DirectOptions | undefined, draft: Draft | undefined;
  let loading = false, generation = 0;
  const draftKey = () => JSON.stringify(group ?? null);

  function sync() {
    const choice = draft?.choice;
    const busy = !!draft?.sending;
    const invalid = !custom.hidden && (!modelId.test(custom.value.trim()) || custom.value.trim() === "codex-default");
    fields.inert = custom.disabled = input.disabled = busy;
    input.placeholder = choice
      ? ui("直接发给 ", "Message ") + agentName(choice.agent) + "…"
      : ui("输入第一条消息…", "Write your first message…");
    status.textContent = busy ? ui("正在创建会话…", "Starting session…") : "";
    error.textContent = draft?.error || (invalid && custom.value ? ui("请填写有效的模型 ID。", "Enter a valid model ID.") : "");
    send.disabled = busy || !choice || !input.value.trim() || invalid || loading || !data;
    if (send.ariaBusy !== String(busy)) {
      send.ariaBusy = String(busy);
      send.replaceChildren(busy ? tag("span", "ds-spinner") : icon("arrow-up", 16));
    }
  }

  function draw() {
    const targets = data?.targets ?? [];
    const available = targets.length > 0;
    const current = targets.find(row => row.id === draft?.choice?.target);
    const machines = new Map(targets.map(row => [row.machineKey, machineName(row.machine)]));
    const names = [...machines.values()];
    const machineKey = current?.machineKey ?? (group && machines.has(group.machineKey) ? group.machineKey : "");
    const places = targets.filter(row => row.machineKey === machineKey);
    const agents = data?.machines.find(row => row.key === machineKey)?.agents ?? [];
    const selected = agents.find(row => row.id === draft?.choice?.agent);
    const models = selected?.models ?? [];
    const defaultModel = draft?.choice?.model;
    const customModel = defaultModel !== undefined && !models.some(row => row.id === defaultModel);
    const choose = ui("请选择", "Select…");
    fields.hidden = !available;
    notice.hidden = !!current;
    directory.hidden = !current;
    path.title = path.textContent = current?.path ?? "";
    retry.hidden = loading;
    projects.hidden = loading || available || !data;
    message.textContent = loading ? ui("正在读取电脑和项目…", "Loading computers and projects…")
      : !data ? ui("读不到可选项目，请重试或更新中枢。", "Could not load projects. Retry or update the hub.")
      : !available ? ui("没有可用的项目，请检查电脑连接和 Agent。", "No projects available. Check the computer and agent.")
      : ui("请选择可用的电脑和项目。", "Choose an available computer and project.");
    fill(computer.select, [
      ...(!machineKey ? [["", choose] as [string, string]] : []),
      ...[...machines].map(([id, name]): [string, string] => [id, names.indexOf(name) === names.lastIndexOf(name) ? name : name + " · " + id.slice(-8)]),
    ], machineKey);
    fill(project.select, [
      ...(!current ? [["", choose] as [string, string]] : []),
      ...places.map(row => [row.id, places.some(other => other.id !== row.id && other.project === row.project)
        ? row.project + " · " + row.path : row.project] as [string, string]),
    ], current?.id ?? "");
    fill(agent.select, agents.map(row => [row.id, agentName(row.id)]), selected?.id ?? "");
    fill(model.select, [
      ["", t("defaultLabel")],
      ...models.map(row => [row.id, row.name ?? row.id] as [string, string]),
      ...(selected?.id === "antigravity" && models.length ? [] : [[customId, ui("自定义…", "Custom…")] as [string, string]]),
    ], customModel ? customId : (defaultModel ?? ""));
    project.select.disabled = !machineKey;
    agent.select.disabled = !current;
    model.select.disabled = !selected;
    custom.hidden = !customModel;
    custom.value = customModel ? defaultModel : "";
    sync();
  }

  function change(id: string, chosenAgent?: string) {
    if (!data || !draft || draft.sending) return;
    draft.error = "";
    draft.choice = chooseStart(data, id, chosenAgent);
    draw();
  }
  computer.select.onchange = () => {
    const current = data?.targets.find(row => row.id === draft?.choice?.target);
    const places = data?.targets.filter(row => row.machineKey === computer.select.value) ?? [];
    const same = current?.projectId && places.find(row => row.projectId === current.projectId);
    change((same || places[0])?.id ?? "");
  };
  project.select.onchange = () => change(project.select.value);
  agent.select.onchange = () => change(project.select.value, agent.select.value);
  model.select.onchange = () => {
    custom.hidden = model.select.value !== customId;
    custom.value = "";
    if (!custom.hidden) custom.focus();
    if (draft?.choice) {
      draft.error = "";
      draft.choice.model = custom.hidden ? model.select.value || undefined : "";
    }
    sync();
  };
  custom.oninput = () => {
    if (draft?.choice) draft.choice.model = custom.value.trim();
    sync();
  };
  input.oninput = () => {
    if (draft) { draft.text = input.value; draft.error = ""; }
    sync();
  };
  input.onkeydown = event => {
    if (!submitOnEnter(event)) return;
    event.preventDefault();
    if (!send.disabled) send.click();
  };
  send.onclick = async () => {
    const active = draft, key = draftKey();
    if (send.disabled || !active?.choice || active.sending) return;
    active.sending = true;
    active.error = "";
    sync();
    const answer = await ask("subject", active.request(active.choice, active.text), reason => { active.error = reason; });
    active.sending = false;
    if (typeof answer?.subjectKey === "string" && /^session:[a-f0-9]{64}$/.test(answer.subjectKey)) {
      active.sent();
      drafts.delete(key);
      active.text = "";
      if (active !== draft) return;
      input.value = "";
      if (!root.closest("[hidden]")) go("remote/" + encodeURIComponent(answer.subjectKey));
    } else if (answer) active.error = ui("没有收到会话编号，请重试。", "Missing session ID. Try again.");
    if (active === draft) sync();
  };

  async function open(seed?: StartGroup) {
    const mine = ++generation;
    group = seed;
    const key = draftKey();
    draft = drafts.get(key) ?? { ...directDraft(), text: "" };
    drafts.set(key, draft);
    input.value = draft.text;
    data = undefined;
    loading = true;
    draw();
    input.focus();
    const result = await item<DirectOptions>("remote", "new");
    if (mine !== generation) return;
    loading = false;
    if (Array.isArray(result?.targets) && Array.isArray(result.machines)) {
      const ready = new Set(result.machines.filter(row => row.agents.length).map(row => row.key));
      data = { ...result, targets: result.targets.filter(row => ready.has(row.machineKey)) };
      const before = draft.text ? draft.choice : undefined;
      const matches = seed ? matchingTargets(data, seed) : data.targets.slice(0, 1);
      const target = before?.target ?? (matches.length === 1 ? matches[0].id : "");
      const selected = chooseStart(data, target, before?.agent);
      draft.choice = selected && (before ?? selected);
    }
    draw();
  }
  localize(() => {
    heading.textContent = newSessionLabel();
    input.ariaLabel = ui("第一条消息", "First message");
    send.ariaLabel = ui("发送", "Send");
    send.title = ui("发送（Enter） · Shift + Enter 换行", "Send (Enter) · Shift + Enter for a new line");
    custom.placeholder = custom.ariaLabel = ui("自定义模型 ID", "Custom model ID");
    retry.textContent = retry.ariaLabel = retry.title = ui("重试", "Retry");
    projects.textContent = projects.ariaLabel = projects.title = ui("管理项目", "Manage projects");
    draw();
  });
  return { root, open };
}
