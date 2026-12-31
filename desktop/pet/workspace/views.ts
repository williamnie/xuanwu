import { ui } from "./ui.ts";
import { petStatus } from "./petStatus.ts";
import { tag, paint, note, icon, type State, type Kid } from "../../../backend-ts/src/core/web/dom.ts";
import { localize, machineName } from "../../../backend-ts/src/core/web/i18n.ts";
import { addProject } from "../../../backend-ts/src/core/web/addProject.ts";
import { homeOf } from "../../../backend-ts/src/core/web/homeRows.ts";
import type { Board } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import type { ProjectsView } from "../../../backend-ts/src/core/packages/projects/projects.ts";
import type { AppAgentSessionList } from "../../../backend-ts/src/app/appSessionContract.ts";
import { ask, item, report } from "./client.ts";
import { helperLabel } from "./relatedTasks.ts";
import { resultLink } from "./results.ts";

export type Go = (route: string) => void;
export const view = <T>(s: State, id: string) => s.pages.find((p) => p.id === id)?.view as T | undefined;
export const projects = (s: State) => view<ProjectsView>(s, "projects");
export const issues = (s: State) => view<Board>(s, "issues")?.issues ?? [];
export { brandMark as logo } from "../../../backend-ts/src/core/web/identity.ts";
export const spacer = () => tag("i", "grow");
export function action(label: string, run: () => unknown, glyph = "", cls = "") {
  const el = tag(
    "button",
    "action " + cls,
    { type: "button", title: label, "aria-label": label },
    glyph ? icon(glyph, 16) : null,
    cls === "mini" ? null : label,
  );
  el.onclick = run;
  return el;
}
export const mini = (label: string, glyph: string, run: () => unknown) => action(label, run, glyph, "mini");
export function row(title: string, click: () => unknown, tail: Kid = null, glyph: Kid = null) {
  const el = action(title, click, "", "desk-row");
  el.replaceChildren(...(glyph ? [glyph] : []), tag("span", "cut", {}, title), spacer(), ...(tail ? [tail] : []));
  return el;
}
export function add(s: State, go: Go) {
  const v = projects(s);
  if (!v?.canAddWithDefaults) {
    report(ui("中枢暂不支持添加项目，请检查项目插件或中枢版本。", "Cannot add projects. Check the project plugin and hub version."));
    return;
  }
  addProject(
    v,
    s.real,
    async (draft, show) => {
      const result = await ask("page", { id: "projects", act: "add", ...draft }, show);
      if (result) return Number(result.created);
    },
    (id) => go("project/" + id),
  );
  const more = document.querySelector<HTMLDetailsElement>("dialog[open] .lab-add-options");
  if (more) more.open = true;
}

export function directory(go: Go, newTask: (name: string) => void) {
  const root = tag("section", "directory"),
    query = tag("input", "ds-input", { type: "search", placeholder: "搜索项目或目录" });
  const rows = tag("div"),
    intro = tag("div"),
    list = tag("div"),
    sessions = tag("div");
  let active = 0,
    version = 0,
    lastLoad = 0,
    showHidden = false,
    state: State;
  localize(() => {
    query.placeholder = ui("搜索项目或目录", "Search projects or directories");
    active = -1;
  });
  function catalog() {
    const source = projects(state);
    if (!source) return;
    const q = query.value.toLowerCase().trim();
    const found = source.projects.filter(
      (p) =>
        (showHidden || !p.hidden) && [p.name, ...p.aliases, ...p.places.map((x) => x.path)].join(" ").toLowerCase().includes(q),
    );
    const counts = new Map<number, number>();
    for (const t of issues(state))
      if (t.projectId && t.status !== "cancelled" && t.status !== "done")
        counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
    paint(rows, [found, [...counts], source.agents], () => [
      tag(
        "div",
        "project-grid project-legend",
        {},
        ...[ui("项目", "Project"), ui("默认执行设备", "Default computer"), "Code Agent", ui("未完成", "Open tasks")].map((t) => tag("span", "", {}, t)),
      ),
      ...found.map((p) => {
        const loc = p.place ?? (p.places.length === 1 ? p.places[0] : null);
        const body = action(p.name, () => go("project/" + p.id), "", "project-open");
        body.replaceChildren(
          icon("folder", 16),
          tag(
            "div",
            "cut",
            {},
            tag("strong", "cut", {}, p.name + (p.hidden ? ui(" · 已隐藏", " · Hidden") : "")),
            note(loc?.path || ui("选择默认目录", "Choose a default directory")),
          ),
        );
        return tag(
          "div",
          "project-grid",
          {},
          body,
          tag("span", "cut", {}, loc ? machineName(loc.machine) : ui("未设置", "Not set")),
          tag("span", "cut", {}, source.agents.find((a) => a.id === p.agent)?.name ?? p.agent ?? ui("跟随默认", "Use default")),
          action((counts.get(p.id) ?? 0) + ui(" 项", " open"), () => go("issues@" + p.id)),
          mini(ui("项目设置", "Project settings"), "settings", () => go("settings/projects/" + p.id)),
        );
      }),
      !found.length && note(ui("没有匹配的项目。", "No matching projects.")),
    ]);
  }
  query.oninput = catalog;
  async function related(id: number) {
    const ticket = ++version;
    lastLoad = Date.now();
    const data = await item<AppAgentSessionList>("remote", "");
    if (ticket !== version || id !== active) return;
    const found = data?.sessions?.filter((s) => s.project_id === id);
    sessions.replaceChildren(
      ...(found?.length
        ? found.map((s) =>
            row(s.title, () => go("remote/" + encodeURIComponent(s.subject_key ?? s.id)), note(s.agent + " · " + machineName(s.machine))),
          )
        : [note(found ? ui("这个项目还没有关联会话。", "No sessions for this project.") : ui("会话暂时不可用。", "Sessions unavailable."))]),
    );
  }
  return {
    root,
    show(s: State, id: number) {
      state = s;
      const v = projects(s);
      if (!v) {
        root.replaceChildren(note(ui("请先在设置中启用项目插件。", "Enable the projects plugin in Settings first.")));
        active = -1;
        return;
      }
      if (!id) {
        if (active !== 0 || !root.contains(rows)) {
          const reveal = action(showHidden ? ui("只看使用中", "Active only") : ui("显示已隐藏", "Show hidden"), () => {
            showHidden = !showHidden;
            reveal.ariaLabel = reveal.title = reveal.textContent = showHidden ? ui("只看使用中", "Active only") : ui("显示已隐藏", "Show hidden");
            catalog();
          });
          root.replaceChildren(
            tag(
              "div",
              "line",
              {},
              query,
              spacer(),
              reveal,
              action(ui("添加项目", "Add project"), () => add(state, go), "plus", "solid"),
            ),
            rows,
          );
        }
        active = 0;
        catalog();
        return;
      }
      const p = v.projects.find((x) => x.id === id);
      if (!p) {
        root.replaceChildren(note(ui("项目不存在或正在刷新。", "Project unavailable or refreshing.")));
        active = -1;
        return;
      }
      const all = issues(s).filter((t) => t.projectId === id);
      if (active !== id) {
        sessions.replaceChildren(note(ui("正在读取会话…", "Loading sessions…")));
        lastLoad = 0;
        active = id;
      }
      if (!root.contains(intro)) root.replaceChildren(intro, list, sessions);
      const where = p.place ?? (p.places.length === 1 ? p.places[0] : null);
      paint(intro, [p, v.agents], () => [
        tag(
          "div",
          "line",
          {},
          action(ui("全部项目", "All projects"), () => go("projects"), "arrow-left"),
          spacer(),
          action(ui("项目设置", "Project settings"), () => go("settings/projects/" + id), "settings"),
          action(ui("新建任务", "New task"), () => newTask(p.name), "plus", "solid"),
        ),
        tag("h2", "", {}, icon("folder", 16), p.name),
        note(p.about),
        note(
          [
            where && machineName(where.machine),
            where?.path,
            v.agents.find((a) => a.id === p.agent)?.name ?? p.agent,
            p.model,
            p.effort,
            p.speed,
          ]
            .filter(Boolean)
            .join("  ·  "),
        ),
      ]);
      paint(list, all, () => [
        tag(
          "h3",
          "line",
          {},
          ui("关联任务", "Related tasks"),
          spacer(),
          action(ui("在看板中查看", "View on board"), () => go("issues@" + id), "columns-3"),
        ),
        ...all.map((t) =>
          row(
            t.title,
            () => go("issues/" + t.id),
            note(
              {
                triage: ui("待处理", "Triage"),
                queued: ui("排队中", "Queued"),
                doing: ui("进行中", "In progress"),
                needs_user: ui("待确认", "Needs review"),
                done: ui("已完成", "Done"),
                cancelled: ui("已取消", "Cancelled"),
              }[t.status],
            ),
            note(t.ref),
          ),
        ),
        !all.length && note(ui("还没有任务。", "No tasks yet.")),
        tag(
          "h3",
          "line",
          {},
          ui("关联会话", "Related sessions"),
          spacer(),
          action(ui("查看 Agents", "View agents"), () => go("remote@" + id), "square-terminal"),
        ),
      ]);
      if (Date.now() - lastLoad > 15000) void related(id);
    },
  };
}

export function activity(list: HTMLElement, completed: HTMLElement, s: State, go: Go, route: string) {
  const h = homeOf(s, Date.now() + s.skew);
  const busy = () => tag("span", "spinner", { title: ui("正在进行", "In progress") });
  const open = (ref: string) => () => go("focus/" + ref);
  const links = h.delivered.map((result) => ({
    title: result.title,
    issue: result.issue,
    ...resultLink(
      result,
      s.todos.find((todo) => todo.ref === result.ref),
    ),
  }));
  paint(completed, [links, route], () =>
    links.length
      ? [
          tag("h3", "group", { title: ui("近 7 天最新的 3 条工作结果", "Three most recent results from the past week") }, ui("最近完成", "Recently completed")),
          ...links.map(({ title, path, label, issue, icon: glyph }) => {
            const source = issue ? "Issue #" + issue : label;
            const b = row(title, () => go(path), note(source), icon(glyph, 15));
            b.setAttribute("aria-label", source + " · " + title);
            if (route === path) b.setAttribute("aria-current", "page");
            return b;
          }),
        ]
      : [],
  );
  paint(list, [h, s.waiting, s.asks, s.grants, s.subjectQuestions, s.subjectNotices, s.jobs.map((j) => j.kind)], () => {
    const group = (label: string, items: HTMLElement[]) => (items.length ? [tag("h3", "group", {}, label), ...items] : []);
    const questionKeys = new Set((s.subjectQuestions ?? []).map(q => q.subjectKey));
    const visibleQuestions = h.questions.filter(t => !s.subjectsVersion || questionKeys.has(`todo:${t.ref.slice(1)}:question`));
    const unclear = s.waiting.filter(a => a.kind === "unclear");
    return [
      ...group(ui("等你决定", "Needs your input"), [
        ...s.asks.map((a) => row(a.text, open(a.ref), note(ui("待确认", "Needs review")))),
        ...s.grants.filter((g) => g.state === "card").map((g) => row(g.text, open(g.ref), note(ui("授权", "Permission")))),
        ...s.waiting.filter((a) => a.kind === "card").map((a) => row(a.text, open(a.ref), note(ui("待确认", "Needs review")))),
        ...visibleQuestions.map((t) => row(t.title, open(t.ref), note(ui("待答复", "Awaiting reply")))),
        ...h.issues.map((t) => row(t.title, () => go("issues/" + t.id), note(t.ref))),
        ...(s.subjectNotices ?? []).map((n) => row(n.title, () => go(n.session ? "remote/" + encodeURIComponent(n.session) : "home"), note(ui("待确认", "Needs review")))),
      ]),
      ...group(ui("正在核对", "Checking"), [
        ...unclear.map((a) => row(a.text.split("\n", 1)[0] || a.ref, open(a.ref), note(a.ref))),
      ]),
      ...group(ui("玄武在跟进", "Following up"), [
        ...s.waiting.filter((a) => a.kind === "countdown" || a.kind === "held").map((a) => row(a.text.split("\n", 1)[0] || a.ref, open(a.ref), note(a.kind === "held" ? ui("已按住", "On hold") : ui("倒计时", "Countdown")))),
        ...h.doing.map((j) => {
          const helper = helperLabel(s.jobs.find((job) => job.ref === j.ref)?.kind ?? "");
          const path = j.issue ? "issues/" + j.issue : "focus/" + j.ref;
          return row(j.title, () => go(path), j.issue ? note("Issue #" + j.issue) : helper ? note(helper) : busy());
        }),
        ...s.waiting.filter((a) => a.kind === "later").map((a) => row(a.text.split("\n", 1)[0] || a.ref, open(a.ref), icon("clock-3", 14))),
        ...[...h.picking, ...h.todos].map((t) =>
          row(
            t.title,
            () =>
              go(
                t.watch || t.sessionTask
                  ? (t.watch ? "followup/" : t.takeover ? "takeover/" : "watch/") + t.ref.slice(1)
                  : "focus/" + t.ref,
              ),
            t.waiting ? icon("clock-3", 14) : busy(),
          ),
        ),
      ]),
    ];
  });
}

const skinNames: Record<string, string> = {
  "turtle-cyber": "Cyber turtle", "turtle-pixel": "Pixel turtle", "turtle-chibi": "Sticker turtle",
  "cat-pixel": "Pixel cat", "terminal-bot": "Mini terminal", "spirit-ghost": "Headphone ghost",
};

interface PetState {
  canPair: boolean;
  paired: boolean;
  visible: boolean;
  roam: boolean;
  quiet: boolean;
  skin: string;
  skins: { ID: string; Label: string }[];
  connection: { state: string; message: string };
}
export async function pet(command?: object): Promise<PetState> {
  const res = await fetch(
    "/desktop/pet",
    command ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) } : {},
  );
  if (!res.ok) throw new Error(ui("桌宠不可用", "Desktop pet unavailable"));
  return res.json();
}
export function petPanel() {
  function pairHere() {
    if (pairing) return;
    const title = tag("input", "ds-input", { required: "", maxlength: "40", value: ui("本机桌宠", "Local desktop pet"), "aria-label": ui("桌宠名称", "Pet name") });
    const send = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, ui("确认配对", "Confirm pairing"));
    const form: HTMLFormElement = tag(
      "form",
      "lab-gate",
      {},
      tag("h2", "", {}, ui("配对本机桌宠", "Pair local desktop pet")),
      note(ui("配对后，这只桌宠可以代你发消息、批准操作。", "This pet will be able to send messages and approve actions on your behalf.")),
      title,
      tag(
        "div",
        "lab-actions",
        {},
        send,
        action(ui("取消", "Cancel"), () => dialog.close()),
      ),
    );
    const dialog: HTMLDialogElement = tag("dialog", "desk-dialog", {}, form);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const name = title.value.trim();
      if (!name || pairing) return;
      dialog.close();
      pairing = true;
      try {
        if (await ask("pair-here", { name })) {
          pairedNow = true;
          await refresh();
        }
      } finally {
        pairing = false;
      }
    };
    dialog.onclose = () => dialog.remove();
    document.body.append(dialog);
    dialog.showModal();
    title.select();
  }
  let pairing = false, pairedNow = false, active = false, changing = false;
  let timer: number;
  const root = tag("section", "directory pets");
  let ticket = 0;
  function visible(on: boolean) {
    if (on === active) return;
    active = on;
    if (on) void refresh();
    else {
      clearTimeout(timer);
      pairedNow = false;
    }
  }
  async function refresh(command?: object) {
    if (!active || changing || (!command && document.hidden)) return;
    clearTimeout(timer);
    const n = ++ticket;
    changing = !!command;
    try {
      const p = await pet(command);
      if (n !== ticket || !active) return;
      if (!p.paired) pairedNow = false;
      const setting = (key: "visible" | "quiet" | "roam", title: string) =>
        row(
          title,
          () => refresh({ action: key, enabled: !p[key] }),
          tag("span", "switch", { role: "switch", "aria-checked": String(p[key]) }),
        );
      paint(root, [p, pairedNow], () => [
        tag("h2", "", {}, ui("桌宠", "Desktop pet")),
        pairedNow && tag("p", "pair-success", { role: "status" },
          ui("已配对。可以在工作台审批了。", "Paired. You can now approve requests in the workspace.")),
        note(petStatus(p) + ui(" · ⌘⌥Space 唤出输入框", " · ⌘⌥Space to open the input box")),
        p.canPair && action(ui("配对本机桌宠", "Pair local desktop pet"), pairHere, "plus", "solid"),
        setting("visible", ui("显示桌宠", "Show desktop pet")),
        setting("roam", ui("自由巡游", "Roam freely")),
        setting("quiet", ui("暂停打扰", "Do not disturb")),
        tag("h3", "", {}, ui("外观", "Appearance")),
        tag(
          "div",
          "skins",
          {},
          ...p.skins.map((s) => {
            const b = action(ui(s.Label, skinNames[s.ID] ?? s.Label), () => refresh({ action: "skin", skin: s.ID }));
            b.setAttribute("aria-pressed", String(p.skin === s.ID));
            b.prepend(tag("img", "", { src: "/pets/" + s.ID + ".png", alt: "" }));
            return b;
          }),
        ),
        action(ui("唤起桌宠输入框", "Open pet chat"), () => refresh({ action: "summon" }), "message-circle", p.canPair ? "" : "solid"),
      ]);
    } catch {
      if (n !== ticket || !active) return;
      paint(root, "failed", () => [
        note(ui("无法连接桌宠。", "Could not connect to the desktop pet.")),
        action(ui("重试", "Retry"), () => refresh()),
      ]);
    } finally {
      if (n === ticket) {
        changing = false;
        // 仅在桌宠设置页可见时核对状态。晚到的查询不能盖过用户操作。
        if (active && !document.hidden) timer = window.setTimeout(() => void refresh(), 2500);
      }
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else void refresh();
  });
  return { root, refresh, visible };
}
