/// <reference lib="dom" />
import { t, zh, locale, localize, machineName, preference, setLanguage, usd, type Language, type Message } from "./i18n.ts";
import { button, clockText, code, dayText, editor as fieldEditor, type Kid, note, paint, prose, qrCode, row, section, tag } from "./dom.ts";
import { projectSettings } from "./projectSettings.ts";
import type { ProjectDetail, ProjectsView } from "../packages/projects/projects.ts";
import { alertSettings } from "./chatAlerts.ts";
import { usagePanel } from "./usagePanel.ts";
import { voicePanel } from "./voicePanel.ts";
import { modelPanel } from "./modelPanel.ts";
import type { State } from "./state.ts";
import { accountFlow, isAccount, toolsTab } from "./setupPanel.ts";

const items = () => [
  ["models", t("models")], ["tools", t("tools")], ["plugins", t("plugins")], ["devices", t("devices")], ["projects", t("projects")], ["language", t("language")], ["grant", t("permissions")], ["memory", t("memory")],
  ["skills", t("skills")], ["mcp", "MCP"], ["files", t("files")], ["usage", t("usage")], ["journal", t("journal")], ["world", t("world")],
] as const;
type Tab = ReturnType<typeof items>[number][0];

export function settingsItems(s: State) {
  return items().filter(([id]) => {
    if (id === "projects") return !!s.pages?.some(page => page.id === "projects");
    if (id === "world") return !s.real;
    if (id === "tools") return !!s.setup;
    if (id === "models" || id === "mcp" || id === "files") return !!s[id];
    return true;
  });
}

/** 左边按用途分组，组里的分类排在正文上头。每个分类的网址不变。 */
export function settingsGroups(s: State) {
  const items = settingsItems(s);
  const groups: Array<[string, string, Tab[]]> = [["model", t("groupModels"), ["models", "usage"]], ["connect", t("groupConnect"), ["plugins", "tools", "devices"]], ["projects", t("projects"), ["projects"]], ["rules", t("groupRules"), ["grant", "files"]],
    ["memory", t("groupMemory"), ["memory", "skills"]], ["general", t("groupGeneral"), ["language"]], ["advanced", t("groupAdvanced"), ["mcp", "journal", "world"]]];
  return groups.map(([id, name, tabs]) => ({ id, name, items: tabs.flatMap(tab => items.filter(([one]) => one === tab)) })).filter(one => one.items.length);
}

export function settingsRoute(where: string, s: State): Tab | undefined {
  const [page, tab] = where.split("/");
  if (page !== "settings") return;
  const available = settingsItems(s);
  return available.find(([id]) => id === tab)?.[0] ?? available[0][0];
}

export function needsAttention(s: State): boolean {
  return !!(s.problem || s.backup?.error || s.mcp?.some(one => one.state === "needs_key"));
}

interface Actions {
  projectDetail(id: number): Promise<ProjectDetail | undefined>;
  ask(path: string, body: unknown, report?: (text: string) => void): Promise<Record<string, unknown> | undefined>;
  post(path: string, body: unknown): Promise<boolean>;
  syncLanguage(): void;
  go(to: string): void;
  render(): void;
  /** 引导走完：去对话页，备好第一句话。 */
  begin(): void;
}

export function settingsPanel({ ask, post, go, render, syncLanguage, begin, projectDetail }: Actions) {
  const nav = tag("nav", "lab-categories");
  const body = tag("div", "lab-settings-body");
  const heading = tag("header", "lab-section", { "aria-live": "polite" });
  const next = tag("footer", "lab-actions");
  const within = tag("nav", "ds-tabs lab-settings-tabs");
  const root = tag("section", "lab-settings", {}, nav, heading, tag("div", "lab-settings-main", {}, within, body), next);
  root.hidden = true;
  const directory = projectSettings({
    go, detail: projectDetail,
    saveDefaults: async (project, set, report) => !!await ask("page", { id: "projects", act: "set", project, set }, report),
    async add(draft, report) {
      const result = await ask("page", { id: "projects", act: "add", ...draft }, report);
      return result ? Number(result.created) : undefined;
    },
    send: body => post("page", { id: "projects", ...body }),
  });
  let current: Tab | undefined;
  let editing = "";
  let looked = false;
  /** 刚配的那台。凭据只在这里露一次，连上或者收起就没了。 */
  let pairing: { name: string; kind: State["devices"][number]["kind"]; uri: string; packaged: boolean } | undefined;
  const world = worldForms();
  let usage = usagePanel();
  const deviceInfo = tag("div"), deviceForm = tag("div");
  const makePanel = (first: boolean) => modelPanel(
    async (change, report) => !!await (first ? ask("onboarding", { step: "models", choice: change.main }, report) : ask("models", change, report)),
    (body, report) => ask("chatgpt", body, report),
    (key, report) => first && "act" in key && key.act === "save" ? ask("onboarding", { step: "models", key }, report) : ask("api-keys", key, report),
    (body, report) => ask("search", body, report), first);
  let models = makePanel(false);
  const voiceForms = () => (["asr", "tts"] as const).map(kind => voicePanel(kind, (body, report) => ask("voice", body, report)));
  let voice = voiceForms();
  let firstModel: ReturnType<typeof modelPanel> | undefined;

  function languagePicker() {
    const choices = [["auto", t("auto")], ["zh", t("chinese")], ["en", t("english")]] as const;
    const select = tag("select", "ds-input", { "aria-label": t("language") },
      ...choices.map(([value, text]) => tag("option", "", { value }, text)));
    select.value = preference;
    select.onchange = () => {
      setLanguage(select.value as Language);
      syncLanguage();
      render();
      root.querySelector<HTMLElement>("select.lab-language")?.focus();
    };
    select.classList.add("lab-language");
    return select;
  }

  let panelLanguage = locale();
  localize(() => {
    root.ariaLabel = t("settings");
    nav.ariaLabel = t("categories");
    if (panelLanguage === locale()) return;
    panelLanguage = locale();
    firstModel = undefined;
    usage.close();
    usage = usagePanel();
    models = makePanel(false);
    voice = voiceForms();
  });

  function guide(step: State["onboarding"]) {
    root.classList.toggle("lab-guide", !!step);
    nav.hidden = !!step;
    heading.hidden = !step;
    next.hidden = !step || step === "models";
    if (!step) return;
    const [number, title, hint] = ({
      models: [1, t("connectModel"), t("modelGuide")],
      tools: [2, t("installTools"), t("toolGuide")],
      devices: [3, t("pairDevice"), t("deviceGuide")],
      projects: [4, t("reviewProjects"), t("projectGuide")],
      plugins: [5, t("pickPlugins"), t("pluginGuide")],
    } as const)[step];
    paint(heading, step, () => [tag("div", "lab-guide-top", {}, tag("span", "ds-mono-label", {}, t("step", number)), languagePicker()),
      tag("h1", "", {}, title), note(hint)]);
    paint(next, step, () => {
      const last = step === "plugins";
      const proceed = button(last ? t("start") : t("next"), async () => { if (await post("onboarding", { step }) && last) begin(); });
      proceed.classList.add("ds-btn--primary");
      return [step === "tools" ? null : button(t("back"), () => post("onboarding", { step, back: true })), tag("span", "spacer"),
        last ? null : button(t("leaveGuide"), () => post("onboarding", { step, leave: true }), { title: t("leaveHint") }), proceed];
    });
  }

  /** 这个项目默认交给谁。 */
  function agentPicker(one: ProjectsView["projects"][number], view: ProjectsView): HTMLElement {
    const names: Array<[string, string]> = [["", t("defaultAgent")], ...view.agents.map(row => [row.id, row.name] as [string, string])];
    const select = tag("select", "", { "aria-label": t("chooseAgent") }, ...names.map(([value, text]) => tag("option", "", { value }, text)));
    select.value = one.agent ?? "";
    select.onchange = () => void post("page", { id: "projects", act: "set", project: one.id, set: { agent: select.value || "none" } });
    return tag("span", "ds-chip-select", {}, names.find(([id]) => id === (one.agent ?? ""))?.[1] ?? one.agent, select);
  }

  const edit = (id: string) => button(t("edit"), async () => { editing = id; render(); }, { small: true });
  const editor = (id: string, title: string, value: string, rows: number, save: (text: string) => Promise<boolean>) =>
    fieldEditor(id, title, value, rows, save, () => { editing = ""; render(); });

  function show(s: State, selected: Tab | undefined, draft?: string, where = "") {
    const tab = s.onboarding ?? selected;
    guide(s.onboarding);
    if (pairing && s.devices.some(device => device.name === pairing!.name && !device.waiting)) pairing = undefined;
    if (tab !== current) {
      if (current === "usage") usage.close();
      if (current === "devices") paint(deviceInfo, null, () => []);
      editing = tab === "models" ? "" : draft ?? "";
      current = tab;
      body.scrollTop = 0;
      models.clear();
      for (const form of voice) form.clear();
      firstModel = undefined;
    }
    root.hidden = !tab;
    if (!tab) {
      paint(body, null, () => []);
      return;
    }
    const groups = settingsGroups(s), group = groups.find(one => one.items.some(([id]) => id === tab));
    paint(nav, [group?.id, groups], () => groups.map(one => {
      const active = one === group;
      const item = tag("button", active ? "ds-nav-item active" : "ds-nav-item",
        { type: "button", ...(active ? { "aria-current": "page" } : {}) }, tag("span", "t", {}, one.name));
      item.onclick = () => go("settings/" + one.items[0][0]);
      return item;
    }));
    const kinds = s.onboarding ? [] : group?.items ?? [];
    within.hidden = kinds.length < 2;
    paint(within, [tab, kinds], () => kinds.map(([id, name]) => {
      const one = tag("button", "", { type: "button", ...(id === tab ? { "aria-current": "page" } : {}) }, name);
      one.onclick = () => go("settings/" + id);
      return one;
    }));

    // 编辑时保留原来的输入框和光标。其它栏的快照仍能照常更新。
    const draw = (data: unknown, children: () => Kid[]) => paint(body, [tab, editing || data], children);
    switch (tab) {
      case "language": draw(s.timeZone, () => [section(t("language"), [languagePicker()], ""), alertSettings(), section(t("hubTimeZone"), [
        fieldEditor("core-time-zone", t("hubTimeZoneIana"), s.timeZone ?? "", 1, value => post("language", { timeZone: value.trim() }), () => undefined),
      ], "")]); break;
      case "models": {
        const panel = s.onboarding ? (firstModel ??= makePanel(true)) : models;
        panel.show(s.models!, draft);
        if (!s.onboarding) for (const form of voice) form.show(s.models!.voice);
        draw(null, () => s.onboarding ? [panel.root] : [panel.root, ...voice.map(form => form.root)]);
        break;
      }
      case "projects": {
        const view = s.pages.find(page => page.id === "projects")?.view as ProjectsView | undefined;
        if (!s.onboarding && view) {
          draw(null, () => [directory.root]);
          if (directory.show(view, where, s.real)) body.scrollTop = 0;
          break;
        }
        draw(view, () => [section(t("projects"), (view?.projects ?? []).map(one =>
          row(one.name, one.places.map(place => note(machineName(place.machine) + " · " + place.path)),
            [...(view!.agents.length && !one.hidden ? [agentPicker(one, view!)] : []), button(one.hidden ? t("unhide") : t("hide"), () => post("page", { id: "projects", act: "set", project: one.id, set: { hidden: !one.hidden } }), { small: true })], one.hidden)),
          t("discoverProjects"))]);
        break;
      }
      case "tools":
        if (s.setup && !s.setup.tools && !looked) { looked = true; void post("setup", { act: "look" }); }
        draw([s.setup?.tools, !!s.setup, s.onboarding], () => [...toolsTab(s, post), ...(s.onboarding ? [] : [section(t("firstRun"), [note(t("againHint")), button(t("runAgain"), () => post("onboarding", { again: true }), { small: true })], "")])]);
        break;
      case "plugins": draw([s.plugins, s.setup], () => pluginsTab(s)); break;
      case "devices":
        paint(body, tab, () => [deviceInfo, deviceForm]);
        devicesTab(s);
        break;
      case "grant": draw(s.grants, () => grantTab(s)); break;
      case "memory": draw([s.memory, s.habits], () => memoryTab(s)); break;
      case "skills": draw(s.skills, () => skillsTab(s.skills)); break;
      case "mcp": {
        const fields = body.querySelectorAll<HTMLInputElement>('input[type="password"]');
        if (![...fields].some(box => box.value || box === document.activeElement)) draw(s.mcp, () => mcpTab(s.mcp!));
        break;
      }
      case "files": draw(s.files, () => filesTab(s.files!)); break;
      case "usage":
        usage.show(s.today);
        draw(s.dailyUsdAlert, () => [usage.root, section(t("dailyAlert"), [editing === "daily-alert"
          ? editor("daily-alert", t("dailyAlert"), String(s.dailyUsdAlert), 1, text => post("daily-alert", { usd: Number(text) }))
          : row(t("alertAt", usd(s.dailyUsdAlert)), [note(t("alertHint"))], [edit("daily-alert")])], "")]);
        break;
      case "journal": draw(s.journal, () => journalTab(s)); break;
      case "world":
        world.jobs(s.jobs);
        draw(null, () => [world.root]);
        break;
    }
  }

  function memoryTab(s: State): Kid[] {
    const rows = (kind: "owner" | "fact") => s.memory.filter(item => item.kind === kind).map(item => editing === item.ref
      ? editor(item.ref, t("editItem", item.ref), item.text, 3, text => post("memory", { ref: item.ref, text }))
      : row(item.text, [note(t("withDate", item.source, dayText(item.at)))], [edit(item.ref), button(t("deleteItem"), () => post("memory", { ref: item.ref }), { icon: "x", small: true })]));
    return [
      section(t("aboutYou"), rows("owner"), t("noOwnerMemory")),
      section(t("facts"), rows("fact"), t("noFacts")),
      section(t("habits"), [editing === "habits" ? editor("habits", t("editHabits"), s.habits, 16, text => post("habits", { text }))
        : tag("div", "lab-habits", {}, prose(s.habits), edit("habits"))], ""),
    ];
  }

  /** 点开才去拿的一个文件。 */
  function fileOf(skill: string, file: string): HTMLElement {
    const box = tag("details", "lab-did", {}, tag("summary", "", {}, file));
    box.ontoggle = async () => {
      if (!box.open || box.children.length > 1) return;
      const answer = await fetch(`/api/skill?name=${encodeURIComponent(skill)}&file=${encodeURIComponent(file)}`).then(got => got.text(), () => t("offline"));
      if (box.children.length < 2) box.append(code(answer));
    };
    return box;
  }
  const skillsTab = (skills: State["skills"]): Kid[] => [section(t("enabledSkills", skills.filter(skill => !skill.off).length), skills.map(skill => {
    const act = (title: string, name: string, icon: string, hint: string) => button(title, () => post("skill", { name: skill.name, act: name }), { icon, small: true, title: hint });
    return row(skill.name, [note(skill.when), note(skill.plugin ? t("bundled") : skill.from ? t("installedFrom", skill.from, skill.commit ? t("version", skill.commit) : "", skill.at ? t("commaValue", dayText(skill.at)) : "") : t("taught")),
      tag("details", "lab-did", {}, tag("summary", "", {}, t("steps")), tag("div", "lab-habits", {}, prose(skill.steps))),
      tag("details", "lab-did", {}, tag("summary", "", {}, t("skillFiles", skill.files.length)), tag("div", "lab-files", {}, ...skill.files.map(file => fileOf(skill.name, file)))),
      skill.plugin ? null : tag("div", "lab-actions", {}, skill.off ? act(t("enable"), "on", "play", t("enableHint")) : act(t("disable"), "off", "pause", t("disableHint")), skill.from ? act(t("update"), "update", "fast-forward", t("updateHint")) : null,
        button(t("deleteItem"), () => post("skill", { name: skill.name }), { icon: "x", small: true }))], [], skill.off);
  }), t("noSkills"))];

  function mcpTab(servers: NonNullable<State["mcp"]>): Kid[] {
      const LEVEL: Record<string, string> = { "": t("unrated"), look: t("readOnly"), change: t("modifies"), send: t("sends"), irreversible: t("irreversible") };
    const word: Record<string, string> = { ok: t("connected"), off: t("disabled"), needs_key: t("needsKey"), needs_login: t("needsLogin"), error: t("notConnected"), connecting: t("connecting") };
    const tone: Record<string, string> = { ok: "ok", error: "error", connecting: "running" };
    return servers.length ? servers.map(one => {
      const act = (body: object) => post("mcp", { name: one.name, ...body });
      const fields = one.needs.map(key => ({
        key, box: tag("input", "ds-input", { type: "password", autocomplete: "off", "aria-label": key }),
      }));
      const level = (tool: typeof one.tools[number]) => {
        const pick = tag("select", "", { "aria-label": t("toolLevel", tool.name) }, ...Object.entries(LEVEL).filter(([key]) => key || !tool.level).map(([key, text]) => tag("option", "", { value: key, ...((tool.level ?? "") === key ? { selected: "" } : {}) }, text)));
        pick.onchange = () => void act({ act: "level", tool: tool.name, level: pick.value });
        return tag("span", "ds-chip-select", {}, LEVEL[tool.level ?? ""], pick);
      };
      return tag("section", "lab-section", {},
        tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, one.name), one.about ? note(one.about) : null, note(one.how)), tag("span", "ds-status-pill", { "data-tone": tone[one.state] ?? "idle" }, word[one.state])),
        one.state === "error" ? tag("p", "lab-problem", {}, one.problem) : null,
        ...(fields.length ? [tag("div", "lab-field", {}, ...fields.flatMap(({ key, box }) => [tag("span", "ds-mono-label", {}, key), box]), note(t("localOnly")),
          tag("div", "lab-actions", {}, button(t("keysReady"), async () => { if (await act({ act: "keys", keys: Object.fromEntries(fields.map(({ key, box }) => [key, box.value])) })) { for (const { box } of fields) box.value = ""; render(); } }, { icon: "check", small: true })))] : []),
        one.login ? tag("div", "lab-field", {}, note(t("authorize")), tag("a", "ds-btn ds-btn--sm lab-link", { href: one.login, target: "_blank", rel: "noopener noreferrer" }, t("login"))) : null,
        one.tools.length ? tag("details", "lab-did", {}, tag("summary", "", {}, t("toolCount", one.tools.length, one.tools.some(tool => !tool.level) ? t("unratedCount", one.tools.filter(tool => !tool.level).length) : "")),
          tag("div", "lab-habits", {}, ...one.tools.map(tool => row(tool.name, [note(tool.description.length > 200 ? t("excerpt", tool.description.slice(0, 200)) : tool.description)], [level(tool)])))) : null,
        tag("div", "lab-actions", {}, one.state === "off" ? button(t("enable"), () => act({ act: "on" }), { icon: "play", small: true }) : button(t("disable"), () => act({ act: "off" }), { icon: "pause", small: true }),
          one.state === "off" ? null : button(t("reconnect"), () => act({ act: "again" }), { icon: "fast-forward", small: true, title: t("reconnectHint") }), button(t("deleteItem"), () => act({ act: "remove" }), { icon: "x", small: true, title: t("deleteConfig") })));
    }) : [section(t("mcpServers"), [], t("noMcp"))];
  }

  function filesTab(files: NonNullable<State["files"]>): Kid[] {
      const FILE_WORD: Record<string, string> = { read: t("read"), list: t("listed"), find: t("searched"), take: t("copied"), code: t("dispatched"), write: t("wrote"), edit: t("edit"), move: t("moved"), delete: t("deleteItem"), written: t("written"), denied: t("denied") };
    const save = (change: { block?: string[]; allow?: string[] }) => post("files", { block: files.block, allow: files.allow, ...change });
    const rules = (key: "block" | "allow", title: string, empty: string) => section(title, [
      ...files[key].map(path => row(path, [], [button(t("deleteItem"), () => save({ [key]: files[key].filter(item => item !== path) }), { icon: "x", small: true })])),
      editing === key ? editor(key, title, "", 1, text => save({ [key]: [...files[key], text.trim()] })) : button(t("addOne"), async () => { editing = key; render(); }, { small: true }),
    ], empty);
    const denied = files.seen.filter(item => item.status === "denied");
    const line = (item: typeof files.seen[number]) => row(item.path, [note(t("fileEvent", FILE_WORD[item.status] ?? item.status, dayText(item.at), clockText(item.at, true), item.by ? t("reason", item.by === zh.owner ? t("yourMessage") : item.by) : "", item.why ? t("commaValue", item.why) : ""))]);
    return [
      ...(denied.length ? [section(t("blockedCount", denied.length), denied.slice(0, 20).map(line), "")] : []),
      rules("block", t("blockedPaths"), ""),
      rules("allow", t("allowedPaths"), ""),
      tag("section", "lab-section", {}, note(t("pathsHint"))),
      section(t("recentFiles"), files.seen.filter(item => item.status !== "denied").slice(0, 100).map(line), t("nothingYet")),
      tag("section", "lab-section", {}, tag("a", "ds-btn ds-btn--sm lab-link", { href: "/api/trace", download: "xuanwu-trace.jsonl" }, t("exportLog")), note(t("exportHint"))),
    ];
  }

  /** 能插能拔的。拔掉只是不用了，它记的东西都留着。 */
  function pluginsTab(s: State): Kid[] {
    // 引导里先摆还没接的，要做的事都在上面。
    const rows = s.onboarding ? [...s.plugins].sort((a, b) => Number(a.on) - Number(b.on)) : s.plugins;
    return [section(t("plugins"), rows.map(one => {
      const guided = !!s.setup && isAccount(one.id) && !one.on;
      const flow = guided && isAccount(one.id) && accountFlow(one.id, one.name, s, post, one.asks ? () => { editing = `plug:${one.id}`; render(); } : undefined);
      const flip = (on: boolean, self?: string) => async () => { if (await post("plug", { id: one.id, on, ...(self ? { self } : {}) })) { editing = ""; render(); } };
      if (editing === `plug:${one.id}`) {
        const box = tag("input", "ds-input", { "data-edit": editing, maxlength: "200", "aria-label": one.asks ?? "" });
        return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, one.asks ?? ""), box, tag("div", "lab-actions", {},
          button(t("connect"), async () => flip(true, box.value.trim())(), { icon: "check", small: true }), button(t("cancel"), async () => { editing = ""; render(); }, { icon: "x", small: true })));
      }
      const open = one.id === "projects" && one.on && !s.onboarding ? [button(t("viewProjects"), async () => go("projects"), { small: true })] : [];
      return row(one.name, [note(one.on && one.state ? one.state : one.about), flow], [...open, flow ? tag("span") : one.on ? button(t("disconnect"), flip(false), { icon: "x", small: true, title: t("disconnectHint") }) : button(t("connect"), guided ? () => post("setup", { act: "sign", id: one.id }) : one.asks ? async () => { editing = `plug:${one.id}`; render(); } : flip(true), { icon: "play", small: true })], !one.on);
    }), "")];
  }

  function devicesTab(s: State) {
    const start = (kind: State["devices"][number]["kind"], name: string) => async () => {
      const answer = await ask("pair", { name, kind });
      if (!answer) return;
      editing = "";
      pairing = { name, kind, uri: String(answer.uri), packaged: !!answer.packaged };
      render();
    };
    const naming = (kind: State["devices"][number]["kind"], title: string, value: string) => {
      if (editing !== kind) return button(title, async () => { editing = kind; render(); }, { small: true });
      const box = tag("input", "ds-input", { maxlength: "20", "aria-label": t("deviceName") });
      box.value = value;
      box.dataset.edit = kind;
      return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, kind === "node" ? t("workerName") : t("speakerName")), box, tag("div", "lab-actions", {},
        button(t("getCode"), async () => start(kind, box.value.trim())(), { icon: "check", small: true }), button(t("cancel"), async () => { editing = ""; render(); }, { icon: "x", small: true })));
    };
    const free = (name: string, gap = " ") => { for (let i = 1; ; i++) { const one = i > 1 ? `${name}${gap}${i}` : name; if (!s.devices.some(device => device.name === one)) return one; } };
    const code = () => {
      if (!pairing) return null;
      const { kind, name, uri, packaged } = pairing;
      const given = `XUANWU_PAIR='${uri}'`;
      const nodeTitle = packaged ? t("pairPackaged", name)
        : t("pairSource", name);
      const lines: Array<[string, string]> = kind === "pet" ? [[t("macFolder"), `${given} desktop/pet/build-mac.sh --install`], ["Linux", `${given} xuanwu-pet`]]
        : [["", kind === "node" ? `${given} ${packaged ? "./xuanwu node" : "scripts/core-service.sh install node"}` : uri]];
      return section(kind === "node" ? nodeTitle : kind === "pet" ? t("pairPetHint", name) : t("scanPhone", name), [
        ...(kind === "phone" ? [tag("div", "lab-qr", { role: "img", "aria-label": t("pairingQr") }, qrCode(uri))] : []),
        ...lines.flatMap(([where, text]) => [...(where ? [note(where)] : []), tag("code", "lab-code", {}, text), tag("div", "lab-actions", {}, button(t("copy"), () => navigator.clipboard.writeText(text), { small: true }))]),
        tag("div", "lab-actions", {}, button(t("collapse"), async () => { pairing = undefined; render(); }, { icon: "x", small: true })),
        ...(kind === "node" && packaged ? [note(t("reconnectNode"))] : []),
        note(kind === "node" ? t("nodeWarning") : t("pairingWarning")),
      ], "");
    };
    const machines = !s.onboarding && (s.pages.find(page => page.id === "projects")?.view as ProjectsView | undefined)?.machines;
    paint(deviceInfo, [pairing, s.devices, s.backup, s.browsers, s.bare, s.real, s.onboarding, machines], () => [
      code(),
      !s.onboarding && s.backup && tag("section", "lab-section", {}, tag("p", s.backup.error ? "lab-problem" : "lab-note", { role: "status" },
        s.backup.last ? t("lastBackup", dayText(s.backup.last), clockText(s.backup.last)) : s.backup.error ? t("noBackup") : t("firstBackup"),
        s.backup.error && t("backupError") + s.backup.error),
        s.backup.skipped?.length ? note(t("backupSkipped", s.backup.skipped.length, s.backup.skipped.slice(0, 5).join(t("listSeparator")), s.backup.skipped.length > 5 ? t("ellipsis") : "")) : null),
      ...(s.bare ? [section(t("exposed"), [note(t("isolation"))], "")] : []),
      ...(s.real && !s.onboarding ? [section(t("browsers"), s.browsers.map(one => row(one.name, [note(t("trustedAt", dayText(one.at), clockText(one.at)))], [button(t("revoke"), () => post("forget", { id: one.id }), { icon: "x", small: true, title: t("revokeBrowser") })])), "")] : []),
      machines && !!machines.length && section(t("spaceDevices"), machines.map(machine => {
        const name = machineName(machine.name);
        const limit = tag("select", "ds-input", { "aria-label": t("parallelLimit", name) },
          ...Array.from({ length: 8 }, (_, i) => tag("option", "", { value: String(i + 1) }, t("jobCount", i + 1))));
        limit.value = String(machine.most);
        limit.onchange = async () => {
          limit.disabled = true;
          if (!await post("page", { id: "projects", act: "most", machine: machine.name, count: Number(limit.value) })) limit.value = String(machine.most);
          limit.disabled = false;
        };
        return tag("label", "lab-row lab-limit-machine", {}, tag("span", "lab-row-main", {}, name + (machine.online ? "" : t("notOnline"))), limit);
      }), ""),
      section(t("yourDevices"), s.devices.map(device => row(device.name, [note(`${device.kind === "node" ? t("worker") : ""}${device.waiting ? t("unusedCode") : device.online ? t("online") : t("disconnectedDevice")}${device.waiting || device.usedAt === null ? "" : t("usedAt", dayText(device.usedAt), clockText(device.usedAt))}${device.push ? t("pushEnabled") : ""}`)],
        [button(t("revoke"), async () => { if (await post("unpair", { id: device.id }) && pairing?.name === device.name) { pairing = undefined; render(); } }, { icon: "x", small: true, title: t("revokeDevice") })], device.waiting)), s.onboarding ? t("setupNoDevices") : t("noDevices")),
    ]);
    paint(deviceForm, [s.onboarding, editing || s.devices], () => [
      section(t("pair"), [naming("phone", t("pairPhone"), free(t("phone"))), naming("pet", t("pairPet"), free(t("pet"))), ...(!s.onboarding ? [naming("node", t("pairComputer"), free(t("computer"), "-"))] : [])], ""),
      tag("section", "lab-section", {}, note(t("networkWarning"))),
    ]);
  }

  function grantTab(s: State): Kid[] {
    const change = (ref: string, text: string, to: string, name: string) => button(text, () => post("grant", { ref, state: to }), { icon: name, small: true, danger: to === "off" });
    return [
      section(t("grants"), s.grants.filter(g => !g.ban && g.state !== "card").map(g => row(g.text, [], [g.state === "on" ? change(g.ref, t("pause"), "paused", "pause") : change(g.ref, t("resume"), "on", "play"), change(g.ref, t("turnOff"), "off", "x")])), t("noGrants")),
      section(t("bans"), s.grants.filter(g => g.ban).map(g => row(g.text, [], [change(g.ref, t("lift"), "off", "x")])), t("none")),
    ];
  }

  const journalTab = (s: State): Kid[] => [
    tag("section", "lab-section", {},
      tag("div", "lab-journal-head", {}, tag("h2", "ds-mono-label", {}, t("auditLog")),
        button(t("viewUsage"), async () => go("settings/usage"), { small: true })),
      !s.journal.length && note(t("nothingYet")),
      ...s.journal.map(line => tag("div", "lab-journal", { "data-tone": line.tone }, tag("time", "ds-mono-label", {}, clockText(line.at, true)), tag("span", "", {}, line.text))))];

  /** 替外面的世界说话：别人发消息、日历变了、活做完了。 */
  function worldForms() {
    const field = (key: Message, control: HTMLElement) => {
      control.dataset.draft = key;
      return tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, t(key)), control);
    };
    const form = (title: string, fields: HTMLElement[], go: string, body: () => unknown, clear: HTMLInputElement | HTMLTextAreaElement) => {
      const one = tag("form", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...fields, tag("button", "ds-btn ds-btn--sm", { type: "submit" }, go));
      one.onsubmit = async event => { event.preventDefault(); if (await post("world", body())) clear.value = ""; };
      return one;
    };
    const name = tag("input", "ds-input");
    const words = tag("textarea", "ds-textarea", { rows: "3" });
    const from = tag("input", "ds-input", { type: "datetime-local" });
    const to = tag("input", "ds-input", { type: "datetime-local" });
    const title = tag("input", "ds-input");
    const which = tag("select", "ds-input");
    const good = tag("select", "ds-input", {}, tag("option", "", { value: "1" }), tag("option", "", { value: "" }));
    const result = tag("textarea", "ds-textarea", { rows: "3" });
    let known = "";
    const root = tag("div");
    localize(() => {
      if (name.value === name.defaultValue) name.value = t("sampleName");
      name.defaultValue = t("sampleName");
      name.placeholder = t("sender");
      words.placeholder = t("sampleMessage");
      title.placeholder = t("sampleEvent");
      result.placeholder = t("resultHint");
      good.options[0].text = t("succeeded");
      good.options[1].text = t("jobFailed");
      known = "";
      root.replaceChildren(
        form(t("simulateMessage"), [field("sender", name), field("message", words)], t("sendToXuanwu"), () => ({ kind: "message", name: name.value, text: words.value }), words),
        form(t("simulateResult"), [field("job", which), field("outcome", good), field("result", result)], t("submitResult"), () => ({ kind: "job", ref: which.value, ok: !!good.value, text: result.value }), result),
        form(t("simulateEvent"), [field("from", from), field("to", to), field("event", title)], t("addEvent"), () => ({ kind: "calendar", from: from.value, to: to.value, text: title.value }), title));
    });
    return {
      root,
      jobs(list: State["jobs"]) {
        const next = JSON.stringify(list.map(job => [job.ref, job.task]));
        if (next === known) return;
        known = next;
        const before = which.value;
        which.replaceChildren(...(list.length ? list.map(job => tag("option", "", { value: job.ref }, `${job.ref} ${job.task}`)) : [tag("option", "", { value: "" }, t("noRunning"))]));
        if (list.some(job => job.ref === before)) which.value = before;
      },
    };
  }

  return { root, show };
}
