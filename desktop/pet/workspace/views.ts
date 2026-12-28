import { tag, paint, note, icon, prose, type State, type Kid } from "../../../backend-ts/src/core/web/dom.ts";
import { machineName } from "../../../backend-ts/src/core/web/i18n.ts";
import { addProject } from "../../../backend-ts/src/core/web/addProject.ts";
import { homeOf, type Delivered } from "../../../backend-ts/src/core/web/homeRows.ts";
import type { Board, BoardDetail } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import type { ProjectsView } from "../../../backend-ts/src/core/packages/projects/projects.ts";
import type { AppAgentSessionList } from "../../../backend-ts/src/app/appSessionContract.ts";
import { ask, item, report } from "./client.ts";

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
    report("中枢暂不支持添加项目，请检查项目插件或中枢版本。");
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
        ...["项目", "默认执行设备", "Code Agent", "未完成"].map((t) => tag("span", "", {}, t)),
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
            tag("strong", "cut", {}, p.name + (p.hidden ? " · 已隐藏" : "")),
            note(loc?.path || "选择默认目录"),
          ),
        );
        return tag(
          "div",
          "project-grid",
          {},
          body,
          tag("span", "cut", {}, loc ? machineName(loc.machine) : "未设置"),
          tag("span", "cut", {}, source.agents.find((a) => a.id === p.agent)?.name ?? p.agent ?? "跟随默认"),
          action((counts.get(p.id) ?? 0) + " 项", () => go("issues@" + p.id)),
          mini("项目设置", "settings", () => go("settings/projects/" + p.id)),
        );
      }),
      !found.length && note("没有匹配的项目。"),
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
            row(s.title, () => go("remote/" + encodeURIComponent(s.subject_key ?? s.id)), note(s.agent + " · " + s.machine)),
          )
        : [note(found ? "这个项目还没有关联会话。" : "会话暂时不可用。")]),
    );
  }
  return {
    root,
    show(s: State, id: number) {
      state = s;
      const v = projects(s);
      if (!v) {
        root.replaceChildren(note("请先在设置中启用项目插件。"));
        active = -1;
        return;
      }
      if (!id) {
        if (active !== 0 || !root.contains(rows)) {
          const reveal = action("显示已隐藏", () => {
            showHidden = !showHidden;
            reveal.textContent = showHidden ? "只看使用中" : "显示已隐藏";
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
              action("添加项目", () => add(state, go), "plus", "solid"),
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
        root.replaceChildren(note("项目不存在或正在刷新。"));
        active = -1;
        return;
      }
      const all = issues(s).filter((t) => t.projectId === id);
      if (active !== id) {
        sessions.replaceChildren(note("正在读取会话…"));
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
          action("全部项目", () => go("projects"), "arrow-left"),
          spacer(),
          action("项目设置", () => go("settings/projects/" + id), "settings"),
          action("新建任务", () => newTask(p.name), "plus", "solid"),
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
          "关联任务",
          spacer(),
          action("在看板中查看", () => go("issues@" + id), "columns-3"),
        ),
        ...all.map((t) =>
          row(
            t.title,
            () => go("issues/" + t.id),
            note(
              {
                triage: "待处理",
                queued: "排队中",
                doing: "进行中",
                needs_user: "待确认",
                done: "已完成",
                cancelled: "已取消",
              }[t.status],
            ),
            note(t.ref),
          ),
        ),
        !all.length && note("还没有任务。"),
        tag(
          "h3",
          "line",
          {},
          "关联会话",
          spacer(),
          action("查看 Agents", () => go("remote@" + id), "square-terminal"),
        ),
      ]);
      if (Date.now() - lastLoad > 15000) void related(id);
    },
  };
}

export function activity(list: HTMLElement, completed: HTMLElement, s: State, go: Go) {
  const h = homeOf(s, Date.now() + s.skew);
  const busy = () => tag("span", "spinner", { title: "正在进行" });
  const open = (ref: string) => () => go("focus/" + ref);
  paint(completed, h.delivered, () =>
    h.delivered.length
      ? [
          tag("h3", "group", { title: "近 7 天最新的 3 条工作结果" }, "最近完成"),
          ...h.delivered.map((t) => {
            const b = row(t.title, () => previewResult(t, go), note(resultSource(t)), icon("circle-check", 14));
            b.setAttribute("aria-haspopup", "dialog");
            return b;
          }),
        ]
      : [],
  );
  paint(list, [h, s.waiting, s.asks, s.grants], () => {
    const group = (label: string, items: HTMLElement[]) => (items.length ? [tag("h3", "group", {}, label), ...items] : []);
    return [
      ...group("等你决定", [
        ...s.asks.map((a) => row(a.text, open(a.ref), note("待确认"))),
        ...s.grants.filter((g) => g.state === "card").map((g) => row(g.text, open(g.ref), note("授权"))),
        ...s.waiting.filter((a) => a.kind !== "started").map((a) => row(a.text, open(a.ref), note("待确认"))),
        ...h.questions.map((t) => row(t.title, open(t.ref), note("待答复"))),
        ...h.issues.map((t) => row(t.title, () => go("issues/" + t.id), note(t.ref))),
      ]),
      ...group("玄武在跟进", [
        ...h.doing.map((j) => row(j.title, () => go(j.issue ? "issues/" + j.issue : "focus/" + j.ref), busy())),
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

function resultSource(t: Delivered) {
  return t.issue ? "任务" : t.review ? "评审" : t.watch ? "跟进" : "待办";
}

// 预览只读，不改路由。没有独立详情的普通待办也可以直接查看结果。
function previewResult(t: Delivered, go: Go) {
  const body = tag("div", "result-body");
  const dialog = tag("dialog", "desk-dialog result-preview", { "aria-labelledby": "result-title" });
  const close = () => dialog.close();
  const when = new Date(t.at).toLocaleString("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
  dialog.append(
    tag(
      "div",
      "line",
      {},
      note([resultSource(t), t.ref, when].filter(Boolean).join(" · ")),
      spacer(),
      mini("关闭", "x", close),
    ),
    tag("h2", "", { id: "result-title" }, t.title),
    body,
  );
  const source = t.issue
    ? ["打开任务", "issues/" + t.issue]
    : t.review
      ? ["查看评审", "review/" + encodeURIComponent(t.review)]
      : t.watch && /^T[0-9]+$/.test(t.ref)
        ? ["查看跟进", "followup/" + t.ref.slice(1)]
        : null;
  if (source)
    dialog.append(
      action(
        source[0],
        () => {
          close();
          go(source[1]);
        },
        "arrow-right",
      ),
    );
  dialog.onclose = () => dialog.remove();
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) close();
  };
  document.body.append(dialog);
  dialog.showModal();
  const summary = t.result.trim();
  if (!t.issue) {
    body.append(summary ? prose(summary) : note(t.review ? "已生成评审记录，请查看评审详情。" : "已完成，没有附加说明。"));
    return;
  }
  body.append(summary ? prose(summary) : note("正在读取任务结果…"));
  void item<BoardDetail>("issues", t.issue).then((detail) => {
    if (!dialog.open) return;
    const text = detail?.result?.trim() || summary;
    body.replaceChildren(
      text ? prose(text) : note(detail ? "任务已完成，没有附加说明。" : "暂时无法读取结果，请打开任务查看。"),
    );
  });
}
interface PetState {
  canPair: boolean;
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
  if (!res.ok) throw new Error("桌宠不可用");
  return res.json();
}
export function petPanel() {
  function pairHere() {
    if (pairing) return;
    const title = tag("input", "ds-input", { required: "", maxlength: "40", value: "本机桌宠", "aria-label": "桌宠名称" });
    const send = tag("button", "ds-btn ds-btn--primary", { type: "submit" }, "确认配对");
    const form: HTMLFormElement = tag(
      "form",
      "lab-gate",
      {},
      tag("h2", "", {}, "配对本机桌宠"),
      note("配对后，这只桌宠可以代你发消息、批准操作。"),
      title,
      tag(
        "div",
        "lab-actions",
        {},
        send,
        action("取消", () => dialog.close()),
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
          report("已配对。桌宠将在 15 秒内连接。");
          await refresh();
          setTimeout(() => {
            if (!root.hidden) void refresh();
          }, 16000);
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
  let pairing = false;
  const root = tag("section", "directory pets");
  let ticket = 0;
  async function refresh(command?: object) {
    const n = ++ticket;
    try {
      const p = await pet(command);
      if (n !== ticket) return;
      const setting = (key: "visible" | "quiet" | "roam", title: string) =>
        row(
          title,
          () => refresh({ action: key, enabled: !p[key] }),
          tag("span", "switch", { role: "switch", "aria-checked": String(p[key]) }),
        );
      root.replaceChildren(
        tag("h2", "", {}, "桌宠"),
        note((p.connection.state === "online" ? "已连接" : p.connection.message || "等待连接") + " · ⌘⌥Space 唤出输入框"),
        ...(p.canPair ? [action("配对本机桌宠", pairHere, "plus", "solid")] : []),
        setting("visible", "显示桌宠"),
        setting("roam", "自由巡游"),
        setting("quiet", "暂停打扰"),
        tag("h3", "", {}, "外观"),
        tag(
          "div",
          "skins",
          {},
          ...p.skins.map((s) => {
            const b = action(s.Label, () => refresh({ action: "skin", skin: s.ID }));
            b.setAttribute("aria-pressed", String(p.skin === s.ID));
            b.prepend(tag("img", "", { src: "/pets/" + s.ID + ".png", alt: "" }));
            return b;
          }),
        ),
        action("唤起桌宠输入框", () => refresh({ action: "summon" }), "message-circle", "solid"),
      );
    } catch {
      root.replaceChildren(
        note("无法连接桌宠。"),
        action("重试", () => refresh()),
      );
    }
  }
  return { root, refresh };
}
