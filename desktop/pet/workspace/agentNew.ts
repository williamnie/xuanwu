import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { icon, note, tag } from "../../../backend-ts/src/core/web/dom.ts";
import { currentLanguage, localize, machineName } from "../../../backend-ts/src/core/web/i18n.ts";
import { submitOnEnter } from "./agentConversation.ts";
import { effortsFor } from "../../../backend-ts/src/app/sessionReplySettings.ts";
import { levelName } from "./agentSettings.ts";
import { agentIcon, agentName } from "./agentList.ts";
import { popup } from "./agentSidebar.ts";
import { chooseStart, directDraft, matchingTargets, newSessionLabel, startInGroup, withStartModel, type StartGroup, type StartSelection } from "./agentStart.ts";
import { ask, item } from "./client.ts";
import { action, spacer, type Go } from "./views.ts";

const ui = (zh: string, en: string) => currentLanguage() === "zh" ? zh : en;
type Draft = ReturnType<typeof directDraft> & {
  text: string; choice?: StartSelection; sending?: boolean; error?: string;
};

function picker(onPick: (id: string) => void) {
  const trigger = action("", () => {});
  const panel = tag("div", "agent-menu agent-scroll", { role: "group" });
  const { wrap, close } = popup(trigger, panel);
  wrap.classList.add("agent-model");
  function show(label: string, value: string, glyph: string, choices: { id: string; label: string }[], selected?: string) {
    trigger.title = trigger.ariaLabel = label + " · " + value;
    trigger.replaceChildren(...(glyph ? [icon(glyph, 15)] : []), tag("span", "cut", {}, value), icon("chevron-down", 13));
    panel.ariaLabel = label;
    panel.replaceChildren(...choices.map(row => {
      const option = action(row.label, () => {
        close();
        onPick(row.id);
      });
      option.setAttribute("aria-pressed", String(row.id === selected));
      option.replaceChildren(tag("span", "cut", {}, row.label), spacer());
      if (row.id === selected) option.append(icon("check", 14));
      return option;
    }));
  }
  return { wrap, panel, close, show };
}

export function agentNew(go: Go) {
  const input = tag("textarea", "ds-input", { rows: "4", maxlength: "4000" });
  const send = tag("button", "ds-btn ds-btn--sm", { type: "button" }, icon("arrow-up", 16));
  const title = tag("h1", "cut");
  const computer = tag("span", "line agent-new-machine");
  const heading = tag("div", "line agent-new-heading", {}, icon("folder", 16), title, computer);
  const destination = picker(id => change(id));
  const agent = picker(id => change(draft?.choice?.target, id));
  const model = picker(id => {
    if (!draft?.choice || draft.sending) return;
    draft.choice = withStartModel(draft.choice, id || undefined, selected()?.models ?? []);
    // 显式选回默认模型后，迟到的项目配置不能覆盖它。
    if (!id) draft.choice.model = undefined;
    draft.error = "";
    draw();
    input.focus();
  });
  const effort = picker(id => {
    if (!draft?.choice || draft.sending) return;
    draft.choice.effort = id || undefined;
    draft.error = "";
    drawCodex();
    sync();
    input.focus();
  });
  effort.wrap.classList.add("agent-new-effort");
  const fast = action("Fast", () => {
    if (!draft?.choice || draft.sending || fast.disabled) return;
    draft.choice.speed = draft.choice.speed === "fast" ? "standard" : "fast";
    draft.error = "";
    drawCodex();
    sync();
    input.focus();
  }, "", "agent-new-fast");
  fast.setAttribute("role", "switch");
  const status = tag("span", "cut", { role: "status" });
  const error = note("");
  error.setAttribute("role", "alert");
  const tools = tag("div", "line agent-compose-tools", {}, agent.wrap, model.wrap, effort.wrap, fast, spacer(), status, send);
  const card = tag("div", "agent-compose", {}, input, error, tools);
  const message = note("");
  message.setAttribute("role", "status");
  const retry = action("", () => void open(group));
  const projects = action("", () => go("projects"));
  const notice = tag("div", "line agent-new-notice", {}, message, retry, projects);
  const root = tag("section", "agent-new agent-scroll", { hidden: "" },
    tag("div", "agent-foot", {}, heading, destination.wrap, notice, card));

  const drafts = new Map<string, Draft>();
  let group: StartGroup | undefined, data: DirectOptions | undefined, draft: Draft | undefined;
  let loading = false, refreshing = false, generation = 0, timer = 0;
  const draftKey = () => JSON.stringify(group ?? null);
  const here = () => data?.targets.find(row => row.id === draft?.choice?.target);
  const machine = () => data?.machines.find(row => row.key === here()?.machineKey);
  const available = () => machine()?.agents ?? [];
  const selected = () => available().find(row => row.id === draft?.choice?.agent);

  function sync() {
    const busy = !!draft?.sending;
    input.disabled = destination.wrap.inert = agent.wrap.inert = model.wrap.inert = effort.wrap.inert = fast.inert = busy;
    input.placeholder = draft?.choice
      ? ui("直接发给 ", "Message ") + agentName(draft.choice.agent) + "…"
      : ui("输入第一条消息…", "Write your first message…");
    status.textContent = busy ? ui("正在创建会话…", "Starting session…") : "";
    error.textContent = draft?.error ?? "";
    send.disabled = busy || loading || !selected() || !input.value.trim();
    if (send.ariaBusy !== String(busy)) {
      send.ariaBusy = String(busy);
      send.replaceChildren(busy ? tag("span", "ds-spinner") : icon("arrow-up", 16));
    }
  }

  function drawCodex() {
    const choice = draft?.choice, current = selected();
    const visible = current?.id === "codex" && !!machine()?.codexSettings;
    effort.wrap.hidden = fast.hidden = !visible;
    tools.classList.toggle("with-codex", visible);
    if (!visible || !choice) return;
    const model = current.models.find(row => choice.model ? row.id === choice.model : row.isDefault);
    const options = [{ id: "", label: ui("默认", "Default") },
      ...effortsFor("codex", model).map(id => ({ id, label: levelName(id) }))];
    const value = options.find(row => row.id === choice.effort)?.label ?? options[0].label;
    const focused = effort.panel.contains(document.activeElement);
    effort.show(ui("思考强度", "Reasoning effort"), ui("思考 · ", "Effort · ") + value, "", options, choice.effort ?? "");
    if (focused) effort.panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    fast.disabled = model?.fast === false;
    const enabled = choice.speed === "fast";
    fast.setAttribute("aria-checked", String(enabled));
    fast.title = fast.disabled ? ui("这个模型不支持 Fast", "This model does not support Fast.")
      : ui("加快回复，可能增加用量", "Faster replies may increase usage.");
    fast.replaceChildren("Fast", tag("span", "switch", { "aria-hidden": "true", "aria-checked": String(enabled) }));
  }

  function drawModels() {
    const current = selected(), id = draft?.choice?.model;
    if (!current) return;
    const focused = model.panel.contains(document.activeElement);
    const options = [{ id: "", label: ui("默认模型", "Default model") },
      ...current.models.map(row => ({ id: row.id, label: row.name || row.id }))];
    model.show(ui("模型", "Model"), options.find(row => row.id === id)?.label ?? options[0].label, "", options, id ?? "");
    if (!current.models.length) {
      const reload = action(refreshing ? ui("正在获取模型…", "Loading models…") : ui("重新获取模型", "Reload models"), () => void refreshModels());
      reload.disabled = refreshing;
      model.panel.append(reload);
    }
    if (focused) model.panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  // 冷启动时原机可能晚几秒才返回名单。只更新这台电脑的这个 Agent，不重画草稿或改选其他项目。
  async function refreshModels(attempt = 0) {
    const active = selected(), target = here(), mine = generation;
    if (!active || !target || refreshing || active.models.length || root.closest("[hidden]")) return;
    clearTimeout(timer);
    refreshing = true;
    drawModels();
    const result = await item<DirectOptions>("remote", "new");
    if (mine !== generation) return;
    refreshing = false;
    const rows = result?.machines?.find(m => m.key === target.machineKey)?.agents.find(a => a.id === active.id)?.models;
    if (rows?.length) active.models = rows;
    if (active === selected()) {
      // 只给还没动过的选择补上项目默认值，保留手动选择和待重试的原请求。
      if (rows?.length && draft?.choice && !draft.sending && !draft.error) {
        const previous = draft.choice;
        const defaults = chooseStart(data!, target.id, active.id)!;
        draft.choice = withStartModel({ ...defaults, ...previous }, "model" in previous ? previous.model : defaults.model, rows);
      }
      drawModels();
      drawCodex();
    }
    schedule(active === selected() ? attempt + 1 : 0);
  }
  function schedule(attempt = 0) {
    clearTimeout(timer);
    if (selected()?.models.length === 0 && attempt < 3)
      timer = window.setTimeout(() => void refreshModels(attempt), [2500, 5000, 10000][attempt]);
  }

  function draw() {
    const current = here(), coder = selected();
    const bound = group?.project !== undefined;
    const targets = data ? (bound ? matchingTargets(data, group!) : data.targets) : [];
    const ambiguous = bound && targets.length > 1;
    const name = current?.project ?? group?.project ?? newSessionLabel();
    title.textContent = name;
    title.title = current?.path ?? name;
    computer.hidden = !current;
    if (current) computer.replaceChildren(icon(current.machineKey === "local" ? "monitor" : "cloud", 14),
      tag("span", "cut", {}, machineName(current.machine)));
    // 从项目加号进入时，项目和电脑就是上下文。只有同组多份目录才需要区分。
    destination.wrap.hidden = !targets.length || (bound && !ambiguous);
    if (!destination.wrap.hidden) {
      const label = ambiguous ? ui("目录", "Folder") : ui("电脑和项目", "Computer and project");
      const choices = targets.map(row => {
        const duplicate = targets.some(other => other.id !== row.id && other.machineKey === row.machineKey && other.project === row.project);
        return { id: row.id, label: ambiguous ? row.path : [machineName(row.machine), row.project, duplicate && row.path].filter(Boolean).join(" · ") };
      });
      destination.show(label, choices.find(row => row.id === current?.id)?.label ?? ui("选择", "Choose ") + label, "", choices, current?.id);
    }
    notice.hidden = !!current || !loading && !!targets.length;
    retry.hidden = loading;
    projects.hidden = loading || bound || !data;
    message.textContent = loading ? ui("正在连接…", "Connecting…")
      : !data ? ui("读取失败，请重试。", "Unable to load. Try again.")
      : bound ? ui("这台电脑上的项目或 Agent 暂不可用，请检查连接和执行端版本。", "Check this computer’s connection, project and agent version.")
      : ui("没有可用的项目，请检查电脑连接和 Agent。", "No available projects. Check the computer and agent.");
    drawCodex();
    agent.wrap.hidden = model.wrap.hidden = !coder;
    if (coder) {
      agent.show("Agent", agentName(coder.id), agentIcon(coder.id), available().map(row => ({ id: row.id, label: agentName(row.id) })), coder.id);
      drawModels();
    }
    sync();
  }

  function change(id?: string, chosenAgent?: string) {
    if (!id || !data || !draft || draft.sending) return;
    draft.error = "";
    draft.choice = chooseStart(data, id, chosenAgent);
    draw();
    schedule();
    input.focus();
  }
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
    clearTimeout(timer);
    for (const menu of [destination, agent, model, effort]) menu.close();
    group = seed;
    const key = draftKey();
    draft = drafts.get(key) ?? { ...directDraft(), text: "" };
    drafts.set(key, draft);
    input.value = draft.text;
    data = undefined;
    refreshing = false;
    loading = true;
    draw();
    input.focus();
    const result = await item<DirectOptions>("remote", "new");
    if (mine !== generation) return;
    loading = false;
    if (Array.isArray(result?.targets) && Array.isArray(result.machines)) {
      const ready = new Set(result.machines.filter(row => row.agents.length).map(row => row.key));
      data = { ...result, targets: result.targets.filter(row => ready.has(row.machineKey)) };
      draft.choice = startInGroup(data, seed, draft.text ? draft.choice : undefined);
      schedule();
    }
    draw();
  }
  localize(() => {
    input.ariaLabel = ui("第一条消息", "First message");
    send.ariaLabel = ui("发送", "Send");
    send.title = ui("发送（Enter） · Shift + Enter 换行", "Send (Enter) · Shift + Enter for a new line");
    retry.textContent = retry.ariaLabel = retry.title = ui("重试", "Retry");
    projects.textContent = projects.ariaLabel = projects.title = ui("管理项目", "Manage projects");
    draw();
  });
  return { root, open };
}
