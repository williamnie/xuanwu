/// <reference lib="dom" />
import type { ProjectRow, ProjectsView } from "../packages/projects/projects.ts";
import { icon, note, tag } from "./dom.ts";
import { locale, machineName, t } from "./i18n.ts";

type Values = Record<string, string>;
const option = (value: string, label: string) => tag("option", "", { value }, label);
const select = (name: string) => tag("select", "ds-input", { name });
const field = (label: string, control: HTMLElement) => tag("label", "lab-field", {}, tag("span", "", {}, label), control);
const base = (one?: ProjectRow) => ({
  agent: one?.agent ?? "", model: one?.model ?? "", effort: one?.effort ?? "", speed: one?.speed ?? "",
});

/** 新建和编辑使用同一份能力判断。切换助手时，旧助手的参数不能跟过去。 */
export function agentFields(view: ProjectsView, machine: () => string, one?: ProjectRow) {
  const agent = select("agent"), effort = select("effort"), speed = select("speed");
  const model = tag("input", "ds-input", { name: "model", maxlength: "100", placeholder: t("agentInherit"), autocomplete: "off", spellcheck: "false" });
  const hint = note("");
  const root = tag("div", "lab-default-grid", {},
    field(t("defaultCodeAgent"), agent), field(t("modelId"), model),
    field(t("reasoningDepth"), effort), field(t("executionSpeed"), speed), hint);
  const initial = base(one);
  const levels = new Set(["low", "medium", "high", "xhigh", "max"]);
  if (initial.effort) levels.add(initial.effort);
  effort.append(option("", t("agentInherit")), ...[...levels].map(value => option(value, value)));
  speed.append(option("", t("agentInherit")), option("standard", t("standardSpeed")), option("fast", t("fastSpeed")));
  const drafts = new Map([[initial.agent, initial]]);
  let active = initial.agent;
  function values() { return { agent: agent.value, model: model.value.trim(), effort: effort.value, speed: speed.value }; }
  function sync() {
    const selected = view.agents.find(row => row.id === agent.value);
    const canSet = !!selected?.models && !agent.selectedOptions[0]?.disabled;
    model.disabled = effort.disabled = !canSet;
    speed.disabled = !canSet || agent.value !== "codex";
    hint.textContent = agent.selectedOptions[0]?.disabled ? t("agentNotHere")
      : !selected ? view.agents.length ? t("agentFirst") : t("noCodeAgents")
      : !selected.models ? t("agentSettings", selected.name)
      : t("executionHint");
  }
  function switchAgent(next: string) {
    drafts.set(active, { ...values(), agent: active });
    active = next;
    const saved = drafts.get(next);
    agent.value = next;
    model.value = saved?.model ?? "";
    effort.value = saved?.effort ?? "";
    speed.value = saved?.speed ?? "";
    sync();
  }
  function refresh() {
    const where = machine();
    const choices = view.agents.filter(row => !where || !row.machines || row.machines.includes(where));
    const missing = active && !choices.some(row => row.id === active);
    const first = !agent.options.length;
    agent.replaceChildren(option("", t("globalAgent")), ...choices.map(row => option(row.id, row.name)));
    if (missing) {
      const unavailable = option(active, active + t("unavailableAgent"));
      unavailable.disabled = true;
      agent.append(unavailable);
    }
    if (first) {
      agent.value = active;
      model.value = initial.model;
      effort.value = initial.effort;
      speed.value = initial.speed;
      sync();
    } else switchAgent(active);
  }
  agent.onchange = () => switchAgent(agent.value);
  refresh();
  return { root, refresh, valid: () => !agent.selectedOptions[0]?.disabled, patch(): Values {
    const changed: Values = {};
    const current = values();
    if (current.agent !== initial.agent) changed.agent = current.agent || "none";
    for (const key of ["model", "effort", "speed"] as const) {
      if ({ model, effort, speed }[key].disabled) continue;
      if (current[key] !== (current.agent === initial.agent ? initial[key] : "")) changed[key] = current[key] || "none";
    }
    return changed;
  } };
}

type Save = (id: number, change: Values, report: (message: string) => void) => Promise<boolean>;

/** 未保存时不因无关推送重建表单。后台确实改过这几项时，请先读回最新值。 */
export function executionDefaults(save: Save) {
  const root = tag("section", "lab-section lab-execution");
  let current: { view: ProjectsView; one: ProjectRow; key: string } | undefined;
  let loaded = "", dirty = false, busy = false, version = 0, saved = false;
  function redraw(message = "") {
    if (!current) return;
    const { view, one, key } = current, mine = ++version;
    loaded = key;
    dirty = busy = false;
    const machine = select("machine"), folder = select("folder");
    const spots = one.places;
    const only = spots.length === 1 ? spots[0] : undefined;
    const machines = [...new Set(spots.map(spot => spot.machine))];
    const missing = one.place && !spots.some(row => row.machine === one.place!.machine && row.path === one.place!.path);
    machine.append(option("", only ? t("onlyLocation", machineName(only.machine)) : t("noDefaultLocation")),
      ...machines.map(name => option(name, machineName(name) + (view.machines.find(row => row.name === name)?.online ? "" : t("offlineSuffix")))));
    if (missing) {
      const stale = option("!", t("missingLocation"));
      stale.disabled = true;
      machine.append(stale);
    }
    machine.value = missing ? "!" : one.place?.machine ?? "";
    const effective = () => machine.value || only?.machine || "";
    function folders() {
      const list = spots.filter(row => row.machine === machine.value);
      folder.replaceChildren(...list.map(row => option(row.path, row.path)));
      if (!list.length) folder.append(option("", machine.value ? one.place?.path ?? "" : only?.path ?? t("noDefaultLocation")));
      if (machine.value === one.place?.machine && list.some(row => row.path === one.place?.path)) folder.value = one.place.path;
      folder.disabled = !list.length;
    }
    folders();
    const agents = agentFields(view, effective, one);
    machine.onchange = () => { folders(); agents.refresh(); };
    const send = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, t("saveDefaults"));
    const reset = tag("button", "ds-btn", { type: "button" }, t("resetDefaults"));
    const status = tag("span", "lab-note", { role: "status" }, message);
    const form = tag("form", "lab-execution-form", {},
      tag("div", "lab-default-grid", {}, field(t("executionMachine"), machine), field(t("workFolder"), folder)),
      agents.root, tag("footer", "lab-actions", {}, status, reset, send));
    const change = () => {
      const patch = agents.patch();
      if (machine.value !== "!" && (machine.value !== (one.place?.machine ?? "") || machine.value && folder.value !== one.place?.path)) {
        patch.machine = machine.value || "none";
        if (machine.value) patch.folder = folder.value;
      }
      return patch;
    };
    const sync = () => {
      const conflict = current?.key !== loaded;
      dirty = Object.keys(change()).length > 0;
      send.disabled = busy || !dirty || conflict || !agents.valid() || machine.value === "!";
      reset.hidden = !dirty && !conflict;
      if (conflict) status.textContent = t("defaultsChanged");
    };
    reset.onclick = () => { saved = false; redraw(); };
    form.oninput = form.onchange = () => { saved = false; status.textContent = ""; sync(); };
    form.onsubmit = async event => {
      event.preventDefault();
      sync();
      if (send.disabled || !current || current.one.id !== one.id) return;
      const patch = change();
      form.inert = busy = true;
      send.textContent = t("savingDefaults");
      try {
        const ok = await save(one.id, patch, error => { status.textContent = error; });
        if (mine !== version) return;
        if (ok) {
          saved = true;
          if (current.key !== loaded) redraw(t("defaultsSaved"));
          else { dirty = false; status.textContent = t("defaultsSaved"); send.disabled = true; reset.hidden = true; }
        }
      } finally {
        if (mine === version) {
          form.inert = busy = false;
          send.textContent = t("saveDefaults");
        }
      }
    };
    root.replaceChildren(tag("h2", "", {}, t("executionDefaults")), form);
    sync();
  }
  return { root, show(view: ProjectsView, one: ProjectRow) {
    const key = JSON.stringify([locale(), one.id, one.place, one.places.map(p => [p.machine, p.path]), base(one), view.agents, view.machines.map(m => [m.name, m.online])]);
    const changed = current?.one.id !== one.id;
    current = { view, one, key };
    if (changed) saved = false;
    if (changed || (!busy && !dirty && key !== loaded)) {
      redraw(saved ? t("defaultsSaved") : "");
      saved = false;
    }
    else if (!busy && key !== loaded) root.querySelector("form")?.dispatchEvent(new Event("change"));
  } };
}
