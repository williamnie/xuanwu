/// <reference lib="dom" />
import { button, clockText, code, dayText, editor as fieldEditor, type Kid, note, paint, prose, qrCode, row, section, tag } from "./dom.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { usagePanel } from "./usagePanel.ts";
import { voicePanel } from "./voicePanel.ts";
import { modelPanel } from "./modelPanel.ts";
import type { State } from "./state.ts";

const items = [
  ["models", "模型"], ["plugins", "插件"], ["devices", "设备"], ["grant", "授权"], ["memory", "记忆和习惯"],
  ["skills", "技能"], ["mcp", "MCP"], ["files", "文件"], ["usage", "用量"], ["journal", "流水"], ["world", "模拟外面"],
] as const;
type Tab = typeof items[number][0];

export function settingsItems(s: State) {
  return items.filter(([id]) => {
    if (id === "world") return !s.real;
    if (id === "models" || id === "mcp" || id === "files") return !!s[id];
    return true;
  });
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
  ask(path: string, body: unknown, report?: (text: string) => void): Promise<Record<string, unknown> | undefined>;
  post(path: string, body: unknown): Promise<boolean>;
  go(to: string): void;
  render(): void;
}

export function settingsPanel({ ask, post, go, render }: Actions) {
  const nav = tag("nav", "lab-categories", { "aria-label": "设置分类" });
  const body = tag("div", "lab-settings-body");
  const heading = tag("header", "lab-section", { "aria-live": "polite" });
  const next = tag("footer", "lab-actions");
  const root = tag("section", "lab-settings", { "aria-label": "设置" }, nav, heading, body, next);
  root.hidden = true;
  let current: Tab | "projects" | undefined;
  let editing = "";
  /** 刚配的那台。凭据只在这里露一次，连上或者收起就没了。 */
  let pairing: { name: string; kind: State["devices"][number]["kind"]; uri: string; packaged: boolean } | undefined;
  const world = worldForms();
  const usage = usagePanel();
  const deviceInfo = tag("div"), deviceForm = tag("div");
  const makePanel = (first: boolean) => modelPanel(
    async (change, report) => !!await (first ? ask("onboarding", { step: "models", choice: change.main }, report) : ask("models", change, report)),
    (body, report) => ask("chatgpt", body, report),
    (key, report) => first && "act" in key && key.act === "save" ? ask("onboarding", { step: "models", key }, report) : ask("api-keys", key, report),
    (body, report) => ask("search", body, report), first);
  const models = makePanel(false);
  const voice = (["asr", "tts"] as const).map(kind => voicePanel(kind, (body, report) => ask("voice", body, report)));
  let firstModel: ReturnType<typeof modelPanel> | undefined;

  function guide(step: State["onboarding"]) {
    root.classList.toggle("lab-guide", !!step);
    nav.hidden = !!step;
    heading.hidden = !step;
    next.hidden = !step || step === "models";
    if (!step) return;
    const [number, title, hint] = ({
      models: [1, "接上模型", "选一种方式，玄武会先试问一句。收到回答后再继续。"],
      devices: [2, "配手机或桌宠", "模型已接上。配好设备就能收提醒、点同意，也可以以后在设置里配。"],
      projects: [3, "确认找到的项目", "留下常用的，暂时不用的可以隐藏。以后可以从「设置 → 插件」查看项目。"],
      plugins: [4, "选要接的插件", "改动马上生效。跳过会保留当前选择，以后可以在设置里改。"],
    } as const)[step];
    paint(heading, step, () => [tag("span", "ds-mono-label", {}, `第 ${number} 步 / 共 4 步`),
      tag("h1", "", {}, title), note(hint)]);
    paint(next, step, () => {
      const advance = () => post("onboarding", { step });
      const proceed = button(step === "plugins" ? "开始使用" : step === "projects" ? "确认并继续" : "下一步", advance);
      proceed.classList.add("ds-btn--primary");
      return [button("跳过", advance), proceed];
    });
  }

  const edit = (id: string) => button("改", async () => { editing = id; render(); }, { small: true });
  const editor = (id: string, title: string, value: string, rows: number, save: (text: string) => Promise<boolean>) =>
    fieldEditor(id, title, value, rows, save, () => { editing = ""; render(); });

  function show(s: State, selected: Tab | undefined, draft?: string) {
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
    const available = settingsItems(s);
    paint(nav, [tab, available], () => available.map(([id, name]) => {
      const active = tab === id;
      const item = tag("button", active ? "ds-nav-item active" : "ds-nav-item",
        { type: "button", ...(active ? { "aria-current": "page" } : {}) }, tag("span", "t", {}, name));
      item.onclick = () => go("settings/" + id);
      return item;
    }));

    // 编辑时保留原来的输入框和光标。其它栏的快照仍能照常更新。
    const draw = (data: unknown, children: () => Kid[]) => paint(body, [tab, editing || data], children);
    switch (tab) {
      case "models": {
        const panel = s.onboarding ? (firstModel ??= makePanel(true)) : models;
        panel.show(s.models!, draft);
        if (!s.onboarding) for (const form of voice) form.show(s.models!.voice);
        draw(null, () => s.onboarding ? [panel.root] : [panel.root, ...voice.map(form => form.root)]);
        break;
      }
      case "projects": {
        const view = s.pages.find(page => page.id === "projects")?.view as ProjectsView | undefined;
        draw(view, () => [section("项目", (view?.projects ?? []).map(one =>
          row(one.name, one.places.map(place => note(place.machine + " · " + place.path)),
            [button(one.hidden ? "重新列出" : "隐藏", () => post("page", { id: "projects", act: "set", project: one.id, set: { hidden: !one.hidden } }), { small: true })], one.hidden)),
          "还没找到项目。以后在仓库里用 Codex 或 Claude，玄武会自动登记。")]);
        break;
      }
      case "plugins": draw(s.plugins, () => pluginsTab(s)); break;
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
        draw(s.dailyUsdAlert, () => [usage.root, section("每日提醒线（美元）", [editing === "daily-alert"
          ? editor("daily-alert", "每日提醒线（美元）", String(s.dailyUsdAlert), 1, text => post("daily-alert", { usd: Number(text) }))
          : row(`每天折合 ${s.dailyUsdAlert} 美元时提醒一次`, [note("只提醒，不会停下手里的活。")], [edit("daily-alert")])], "")]);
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
      ? editor(item.ref, `改 ${item.ref}`, item.text, 3, text => post("memory", { ref: item.ref, text }))
      : row(item.text, [note(`${item.source}，${dayText(item.at)}`)], [edit(item.ref), button("删", () => post("memory", { ref: item.ref }), { icon: "x", small: true })]));
    return [
      section("关于你", rows("owner"), "还没记什么。这里的它每次都看得到"),
      section("别的事", rows("fact"), "还没有。这里的它要用时才去翻"),
      section("你的习惯", [editing === "habits" ? editor("habits", "改习惯", s.habits, 16, text => post("habits", { text }))
        : tag("div", "lab-habits", {}, prose(s.habits), edit("habits"))], ""),
    ];
  }

  /** 点开才去拿的一个文件。 */
  function fileOf(skill: string, file: string): HTMLElement {
    const box = tag("details", "lab-did", {}, tag("summary", "", {}, file));
    box.ontoggle = async () => {
      if (!box.open || box.children.length > 1) return;
      const answer = await fetch(`/api/skill?name=${encodeURIComponent(skill)}&file=${encodeURIComponent(file)}`).then(got => got.text(), () => "连不上玄武");
      if (box.children.length < 2) box.append(code(answer));
    };
    return box;
  }
  const skillsTab = (skills: State["skills"]): Kid[] => [section(`会的技能 ${skills.filter(skill => !skill.off).length}`, skills.map(skill => {
    const act = (title: string, name: string, icon: string, hint: string) => button(title, () => post("skill", { name: skill.name, act: name }), { icon, small: true, title: hint });
    return row(skill.name, [note(skill.when), note(skill.plugin ? "插件带的，跟着插件走" : skill.from ? `从 ${skill.from} 装的${skill.commit ? `，版本 ${skill.commit}` : ""}${skill.at ? `，${dayText(skill.at)}` : ""}` : "你教的"),
      tag("details", "lab-did", {}, tag("summary", "", {}, "看步骤"), tag("div", "lab-habits", {}, prose(skill.steps))),
      tag("details", "lab-did", {}, tag("summary", "", {}, `看文件 ${skill.files.length}`), tag("div", "lab-files", {}, ...skill.files.map(file => fileOf(skill.name, file)))),
      skill.plugin ? null : tag("div", "lab-actions", {}, skill.off ? act("启用", "on", "play", "它又看得到这个技能") : act("停用", "off", "pause", "留着，但它看不到"), skill.from ? act("更新", "update", "fast-forward", "照原来的地址再拿一次，旧的留底") : null,
        button("删", () => post("skill", { name: skill.name }), { icon: "x", small: true }))], [], skill.off);
  }), "还没有。把技能的 GitHub 地址发给它，它就自己装好；或者教它一遍做法，它会存下来")];

  const LEVEL: Record<string, string> = { "": "没定级", look: "只看", change: "会改东西", send: "会发出去", irreversible: "撤不回" };
  function mcpTab(servers: NonNullable<State["mcp"]>): Kid[] {
    const word: Record<string, string> = { ok: "连着", off: "停用了", needs_key: "差密钥", needs_login: "要登录", error: "没连上", connecting: "正在连" };
    const tone: Record<string, string> = { ok: "ok", error: "error", connecting: "running" };
    return servers.length ? servers.map(one => {
      const act = (body: object) => post("mcp", { name: one.name, ...body });
      const fields = one.needs.map(key => ({
        key, box: tag("input", "ds-input", { type: "password", autocomplete: "off", "aria-label": key }),
      }));
      const level = (tool: typeof one.tools[number]) => {
        const pick = tag("select", "", { "aria-label": `${tool.name} 算哪一级` }, ...Object.entries(LEVEL).filter(([key]) => key || !tool.level).map(([key, text]) => tag("option", "", { value: key, ...((tool.level ?? "") === key ? { selected: "" } : {}) }, text)));
        pick.onchange = () => void act({ act: "level", tool: tool.name, level: pick.value });
        return tag("span", "ds-chip-select", {}, LEVEL[tool.level ?? ""], pick);
      };
      return tag("section", "lab-section", {},
        tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("div", "lab-row-title", {}, one.name), one.about ? note(one.about) : null, note(one.how)), tag("span", "ds-status-pill", { "data-tone": tone[one.state] ?? "idle" }, word[one.state])),
        one.state === "error" ? tag("p", "lab-problem", {}, one.problem) : null,
        ...(fields.length ? [tag("div", "lab-field", {}, ...fields.flatMap(({ key, box }) => [tag("span", "ds-mono-label", {}, key), box]), note("存在这台电脑上，不给模型看。"),
          tag("div", "lab-actions", {}, button("填好了", async () => { if (await act({ act: "keys", keys: Object.fromEntries(fields.map(({ key, box }) => [key, box.value])) })) { for (const { box } of fields) box.value = ""; render(); } }, { icon: "check", small: true })))] : []),
        one.login ? tag("div", "lab-field", {}, note("要你登录授权。在玄武这台电脑的浏览器里打开。"), tag("a", "ds-btn ds-btn--sm lab-link", { href: one.login, target: "_blank", rel: "noopener noreferrer" }, "登录")) : null,
        one.tools.length ? tag("details", "lab-did", {}, tag("summary", "", {}, `${one.tools.length} 个工具${one.tools.some(tool => !tool.level) ? `，${one.tools.filter(tool => !tool.level).length} 个没定级` : ""}`),
          tag("div", "lab-habits", {}, ...one.tools.map(tool => row(tool.name, [note(tool.description.length > 200 ? `${tool.description.slice(0, 200)}……` : tool.description)], [level(tool)])))) : null,
        tag("div", "lab-actions", {}, one.state === "off" ? button("启用", () => act({ act: "on" }), { icon: "play", small: true }) : button("停用", () => act({ act: "off" }), { icon: "pause", small: true }),
          one.state === "off" ? null : button("重连", () => act({ act: "again" }), { icon: "fast-forward", small: true, title: "断开再连，重新看有哪些工具" }), button("删", () => act({ act: "remove" }), { icon: "x", small: true, title: "配置和密钥一起删" })));
    }) : [section("接着的 MCP 服务", [], "还没有。把 MCP 的网址、GitHub 地址或者一段配置发给它，它自己接上；要密钥的话，会在这里出一个空格等你填")];
  }

  const FILE_WORD: Record<string, string> = { read: "读了", list: "看了目录", find: "在里面找", take: "拿了一份", code: "派代码活到", write: "写到", edit: "改", move: "挪走", delete: "删", written: "写好了", denied: "拦下了" };
  function filesTab(files: NonNullable<State["files"]>): Kid[] {
    const save = (change: { block?: string[]; allow?: string[] }) => post("files", { block: files.block, allow: files.allow, ...change });
    const rules = (key: "block" | "allow", title: string, empty: string) => section(title, [
      ...files[key].map(path => row(path, [], [button("删", () => save({ [key]: files[key].filter(item => item !== path) }), { icon: "x", small: true })])),
      editing === key ? editor(key, title, "", 1, text => save({ [key]: [...files[key], text.trim()] })) : button("加一个", async () => { editing = key; render(); }, { small: true }),
    ], empty);
    const denied = files.seen.filter(item => item.status === "denied");
    const line = (item: typeof files.seen[number]) => row(item.path, [note(`${FILE_WORD[item.status] ?? item.status}，${dayText(item.at)} ${clockText(item.at, true)}${item.by ? `，起因：${item.by === "主人" ? "你说的话" : item.by}` : ""}${item.why ? `，${item.why}` : ""}`)]);
    return [
      ...(denied.length ? [section(`拦下的 ${denied.length}`, denied.slice(0, 20).map(line), "")] : []),
      rules("block", "不让看的地方", ""),
      rules("allow", "单独放行的", ""),
      tag("section", "lab-section", {}, note("主目录里别的都能看。点开头的设置、.env、私钥、.git 这类放密钥的地方一直不让看，要看就单独放行。路径用 ~ 或 / 开头。")),
      section("最近看过和动过的", files.seen.filter(item => item.status !== "denied").slice(0, 100).map(line), "还没有"),
      tag("section", "lab-section", {}, tag("a", "ds-btn ds-btn--sm lab-link", { href: "/api/trace", download: "xuanwu-trace.jsonl" }, "导出全部记录"), note("用过的每个工具、碰过的文件、网址、命令都在里面，只能加不能改。")),
    ];
  }

  /** 能插能拔的。拔掉只是不用了，它记的东西都留着。 */
  function pluginsTab(s: State): Kid[] {
    return [section("插件", s.plugins.map(one => {
      const flip = (on: boolean, self?: string) => async () => { if (await post("plug", { id: one.id, on, ...(self ? { self } : {}) })) { editing = ""; render(); } };
      if (editing === `plug:${one.id}`) {
        const box = tag("input", "ds-input", { "data-edit": editing, maxlength: "200", "aria-label": one.asks ?? "" });
        return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, one.asks ?? ""), box, tag("div", "lab-actions", {},
          button("接上", async () => flip(true, box.value.trim())(), { icon: "check", small: true }), button("取消", async () => { editing = ""; render(); }, { icon: "x", small: true })));
      }
      const open = one.id === "projects" && one.on && !s.onboarding ? [button("查看项目", async () => go("projects"), { small: true })] : [];
      return row(one.name, [note(one.on && one.state ? one.state : one.about)], [...open, one.on ? button("拔掉", flip(false), { icon: "x", small: true, title: "它记的东西留着，接回来还在" }) : button("接上", one.asks ? async () => { editing = `plug:${one.id}`; render(); } : flip(true), { icon: "play", small: true })], !one.on);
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
      const box = tag("input", "ds-input", { maxlength: "20", "aria-label": "给它起个名字" });
      box.value = value;
      box.dataset.edit = kind;
      return tag("div", "lab-field", {}, tag("span", "ds-mono-label", {}, kind === "node" ? "给它起个名字，派活时用它说是哪台" : "给它起个名字，对话里会写明是从哪台说的"), box, tag("div", "lab-actions", {},
        button("出码", async () => start(kind, box.value.trim())(), { icon: "check", small: true }), button("取消", async () => { editing = ""; render(); }, { icon: "x", small: true })));
    };
    const free = (name: string, gap = " ") => { for (let i = 1; ; i++) { const one = i > 1 ? `${name}${gap}${i}` : name; if (!s.devices.some(device => device.name === one)) return one; } };
    const code = () => {
      if (!pairing) return null;
      const { kind, name, uri, packaged } = pairing;
      const given = `XUANWU_PAIR='${uri}'`;
      const nodeTitle = packaged ? `在那台电脑的解压目录里运行，配好“${name}”`
        : `在那台电脑的玄武代码目录里运行，配好“${name}”，以后开机自己连`;
      const lines: Array<[string, string]> = kind === "pet" ? [["Mac，在玄武代码目录里", `${given} desktop/pet/build-mac.sh --install`], ["Linux", `${given} xuanwu-pet`]]
        : [["", kind === "node" ? `${given} ${packaged ? "./xuanwu node" : "scripts/core-service.sh install node"}` : uri]];
      return section(kind === "node" ? nodeTitle : kind === "pet" ? `在那台电脑上运行，配好“${name}”` : `用玄武 App 扫，配好“${name}”`, [
        ...(kind === "phone" ? [tag("div", "lab-qr", { role: "img", "aria-label": "配对二维码" }, qrCode(uri))] : []),
        ...lines.flatMap(([where, text]) => [...(where ? [note(where)] : []), tag("code", "lab-code", {}, text), tag("div", "lab-actions", {}, button("复制", () => navigator.clipboard.writeText(text), { small: true }))]),
        tag("div", "lab-actions", {}, button("收起", async () => { pairing = undefined; render(); }, { icon: "x", small: true })),
        ...(kind === "node" && packaged ? [note("以后要重连，在同一个目录运行 ./xuanwu node 就行。")] : []),
        note(kind === "node" ? "只显示这一次，十分钟没人用就作废。连上以后玄武就能在那台看文件、派代码活，规矩跟这台一样；那台不能替你说话。" : "只显示这一次，十分钟没人用就作废。谁拿到它谁就能替你说话，别发给别人。"),
      ], "");
    };
    paint(deviceInfo, [pairing, s.devices, s.backup, s.browsers, s.bare, s.real, s.onboarding], () => [
      code(),
      !s.onboarding && s.backup && tag("section", "lab-section", {}, tag("p", s.backup.error ? "lab-problem" : "lab-note", { role: "status" },
        s.backup.last ? `上次备份在 ${dayText(s.backup.last)} ${clockText(s.backup.last)}` : s.backup.error ? "还没有备份" : "正在做第一次备份",
        s.backup.error && "。备份遇到问题，" + s.backup.error),
        s.backup.skipped?.length ? note(`有 ${s.backup.skipped.length} 个文件像是带着密钥，没备：${s.backup.skipped.slice(0, 5).join("、")}${s.backup.skipped.length > 5 ? "……" : ""}。要留就自己另存一份`) : null),
      ...(s.bare ? [section("凭据没藏住", [note("这台电脑没有能用的隔离工具，玄武跑的命令读得到它自己的凭据。Linux 上装好 bwrap 再重启它")], "")] : []),
      ...(s.real && !s.onboarding ? [section("认过的浏览器", s.browsers.map(one => row(one.name, [note(`${dayText(one.at)} ${clockText(one.at)} 认的`)], [button("撤掉", () => post("forget", { id: one.id }), { icon: "x", small: true, title: "它马上看不到也动不了" })])), "")] : []),
      section("你的设备", s.devices.map(device => row(device.name, [note(`${device.kind === "node" ? "干活的电脑，" : ""}${device.waiting ? "码还没人用" : device.online ? "开着" : "没连着"}${device.waiting || device.usedAt === null ? "" : `，${dayText(device.usedAt)} ${clockText(device.usedAt)} 用过`}${device.push ? "；锁屏时会提醒" : ""}`)],
        [button("撤掉", async () => { if (await post("unpair", { id: device.id }) && pairing?.name === device.name) { pairing = undefined; render(); } }, { icon: "x", small: true, title: "它的凭据马上作废" })], device.waiting)), s.onboarding ? "还没配设备。手机、桌宠和网页共用同一段对话。" : "还没有。手机和桌宠配上以后，说的是同一段对话；别的电脑配上以后，玄武能在那台干活"),
    ]);
    paint(deviceForm, [s.onboarding, editing || s.devices], () => [
      section("配一台", [naming("phone", "配手机", free("手机")), naming("pet", "配桌宠", free("桌宠")), ...(!s.onboarding ? [naming("node", "配电脑", free("电脑", "-"))] : [])], ""),
      tag("section", "lab-section", {}, note("它们要跟这台电脑在同一个局域网里。传输没有加密，别在外面的公共网络上用。一台都没配的时候，这台电脑不对局域网开口。")),
    ]);
  }

  function grantTab(s: State): Kid[] {
    const change = (ref: string, text: string, to: string, name: string) => button(text, () => post("grant", { ref, state: to }), { icon: name, small: true, danger: to === "off" });
    return [
      section("长期授权", s.grants.filter(g => !g.ban && g.state !== "card").map(g => row(g.text, [], [g.state === "on" ? change(g.ref, "暂停", "paused", "pause") : change(g.ref, "恢复", "on", "play"), change(g.ref, "关掉", "off", "x")])), "没有。跟它说“以后这种直接做”，它会起草一张，你点了才生效"),
      section("禁止的", s.grants.filter(g => g.ban).map(g => row(g.text, [], [change(g.ref, "解除", "off", "x")])), "没有"),
    ];
  }

  const journalTab = (s: State): Kid[] => [
    tag("section", "lab-section", {},
      tag("div", "lab-journal-head", {}, tag("h2", "ds-mono-label", {}, "流水，只增不改"),
        button("看用量", async () => go("settings/usage"), { small: true })),
      !s.journal.length && note("还没有"),
      ...s.journal.map(line => tag("div", "lab-journal", { "data-tone": line.tone }, tag("time", "ds-mono-label", {}, clockText(line.at, true)), tag("span", "", {}, line.text))))];

  /** 替外面的世界说话：别人发消息、日历变了、活做完了。 */
  function worldForms(): { root: HTMLElement; jobs(list: State["jobs"]): void } {
    const field = (label: string, control: HTMLElement) => {
      control.dataset.draft = label;
      return tag("label", "lab-field", {}, tag("span", "ds-mono-label", {}, label), control);
    };
    const text = (placeholder: string, value = "") => { const box = tag("input", "ds-input", { placeholder }); box.value = value; return box; };
    const form = (title: string, fields: HTMLElement[], go: string, body: () => unknown, clear: HTMLInputElement | HTMLTextAreaElement) => {
      const one = tag("form", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...fields, tag("button", "ds-btn ds-btn--sm", { type: "submit" }, go));
      one.onsubmit = async event => { event.preventDefault(); if (await post("world", body())) clear.value = ""; };
      return one;
    };
    const name = text("谁", "张三");
    const words = tag("textarea", "ds-textarea", { rows: "3", placeholder: "例如：1.2.3 上生产吧" });
    const from = tag("input", "ds-input", { type: "datetime-local" });
    const to = tag("input", "ds-input", { type: "datetime-local" });
    const title = text("例如：临时出差");
    const which = tag("select", "ds-input");
    const good = tag("select", "ds-input", {}, tag("option", "", { value: "1" }, "做完了"), tag("option", "", { value: "" }, "没做成"));
    const result = tag("textarea", "ds-textarea", { rows: "3", placeholder: "这个活带回来的结果" });
    let known = "";
    return {
      root: tag("div", "", {},
        form("有人发来消息", [field("谁", name), field("说什么", words)], "发给玄武", () => ({ kind: "message", name: name.value, text: words.value }), words),
        form("活有结果了", [field("哪个活", which), field("怎样", good), field("结果", result)], "交回去", () => ({ kind: "job", ref: which.value, ok: !!good.value, text: result.value }), result),
        form("日历多了一件事", [field("从", from), field("到", to), field("什么事", title)], "加上", () => ({ kind: "calendar", from: from.value, to: to.value, text: title.value }), title)),
      jobs(list) {
        const next = JSON.stringify(list.map(job => [job.ref, job.task]));
        if (next === known) return;
        known = next;
        const before = which.value;
        which.replaceChildren(...(list.length ? list.map(job => tag("option", "", { value: job.ref }, `${job.ref} ${job.task}`)) : [tag("option", "", { value: "" }, "现在没有在跑的活")]));
        if (list.some(job => job.ref === before)) which.value = before;
      },
    };
  }

  return { root, show };
}
