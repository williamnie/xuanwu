import { bindButton, ui } from "./ui.ts";
import type { AppAgentSessionList } from "../../../backend-ts/src/app/appSessionContract.ts";
import type { WorkspaceSession as Session } from "../../../backend-ts/src/app/sessionPresentation.ts";
import type { ProjectsView } from "../../../backend-ts/src/core/packages/projects/projects.ts";
import { icon, note, tag, paint } from "../../../backend-ts/src/core/web/dom.ts";
import { atLatest } from "../../../backend-ts/src/core/web/chatUnread.ts";
import { sessionPreview } from "../../../backend-ts/src/core/web/sessionPreview.ts";
import { t, localize, machineName, locale } from "../../../backend-ts/src/core/web/i18n.ts";
import { agentComposer } from "./agentComposer.ts";
import { agentNew } from "./agentNew.ts";
import type { StartGroup } from "./agentStart.ts";
import { message } from "./agentMessages.ts";
import { assistantMessage, userMessage } from "./agentTranscript.ts";
import { pendingText } from "./agentConversation.ts";
import { item } from "./client.ts";
import { action, mini, spacer, type Go } from "./views.ts";
import { sessionPath } from "./navigation.ts";
import { agentName, targetOf } from "./agentList.ts";
import { agentSidebar, popup } from "./agentSidebar.ts";
import { agentUnread } from "./agentUnread.ts";

export function agentPanel(go: Go, projects: () => ProjectsView | undefined, onRead: () => void) {
  const cursor = agentUnread();
  const start = agentNew(go);
  let startGroup: StartGroup | undefined;
  const sidebar = agentSidebar(go, projects, cursor.unread, group => {
    const alreadyOpen = picked === "new";
    startGroup = group;
    go("remote/new");
    if (alreadyOpen) void start.open(group);
  });
  const name = tag("h1", "cut");
  const project = tag("span", "cut");
  const info = tag("div", "agent-menu agent-scroll");
  const details = popup(
    mini("会话详情", "ellipsis", () => {}),
    info,
  );
  const terminal = mini("复制恢复命令", "square-terminal", async () => {
    const active = shown;
    if (!active) return;
    try {
      await navigator.clipboard.writeText(active.resume_command);
      terminal.replaceChildren(icon("check", 15));
      window.setTimeout(() => terminal.replaceChildren(icon("square-terminal", 16)), 1600);
    } catch {
      if (shown?.id !== active.id) return;
      if (info.hidden) details.wrap.querySelector("button")?.click();
      info.querySelector<HTMLElement>("code")?.focus();
    }
  });
  const head = tag("header", "line agent-title", {}, name, project, spacer(), terminal, details.wrap);
  const body = tag("article", "agent-log agent-scroll");
  const down = mini("回到最新消息", "arrow-down", bottom);
  down.hidden = true;
  bindButton(terminal, () => ui("复制恢复命令", "Copy resume command"));
  bindButton(details.wrap.querySelector("button")!, () => ui("会话详情", "Session details"));
  bindButton(down, () => ui("回到最新消息", "Jump to latest"));
  const composer = agentComposer(load, bottom);
  const reading = tag("div", "agent-reading", {}, body, down);
  const root = tag("section", "agent-panel", {}, head, reading, composer.root, start.root);
  let picked = "",
    requested = 0,
    generation = 0,
    lost = false;
  let data: AppAgentSessionList | undefined, shown: Session | undefined;
  function updateLocation() {
    if (shown)
      composer.location(
        shown,
        data?.sessions.find((r) => targetOf(r) === picked || r.id === picked),
      );
  }
  const drawList = (filter?: number) => sidebar.show(picked, data?.sessions, lost, filter);

  function metadata(s: Session) {
    const command = tag("code", "lab-code", { tabindex: "-1" }, s.resume_command);
    const copy = action(ui("复制恢复命令", "Copy resume command"), async () => {
      try {
        await navigator.clipboard.writeText(s.resume_command);
        copy.textContent = ui("已复制", "Copied");
      } catch {
        const range = document.createRange();
        range.selectNodeContents(command);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        copy.textContent = ui("请手动复制", "Copy manually");
      }
    });
    return [
      tag("strong", "", {}, s.title),
      note([agentName(s.agent), s.project, s.branch, machineName(s.machine)].filter(Boolean).join(" · ")),
      note(ui("最近活动 · ", "Last active · ") + new Date(s.last_active_at).toLocaleString(locale())),
      command,
      copy,
    ];
  }

  let follow = true;
  function bottom() {
    follow = true;
    down.hidden = true;
    body.scrollTop = body.scrollHeight;
  }
  body.onscroll = () => {
    follow = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    down.hidden = follow;
  };
  new ResizeObserver(() => {
    if (follow && body.clientHeight) bottom();
  }).observe(body);

  let unavailable = false;
  let frame = 0;
  function checkRead() {
    if (frame || !shown || !cursor.unread.has(targetOf(shown))) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!shown || unavailable || !atLatest({
        live: shown.id === picked && !root.hidden, visible: !document.hidden, focused: document.hasFocus(),
        covered: !!document.querySelector('#app.drawer, dialog[open], [aria-modal="true"]'),
        height: body.clientHeight, remaining: body.scrollHeight - body.scrollTop - body.clientHeight,
      })) return;
      if (cursor.read(shown)) {
        drawList();
        onRead();
      }
    });
  }
  body.addEventListener("scroll", checkRead, { passive: true });
  window.addEventListener("focus", checkRead);
  document.addEventListener("visibilitychange", checkRead);
  document.addEventListener("close", checkRead, true);
  const preview = sessionPreview(root, load, text => {
    const turn = body.querySelector("[data-session-reply]");
    const last = shown?.messages?.at(-1);
    if (!turn || !shown || !last) return;
    const answer = message(assistantMessage(text), last.created_at, agentName(shown.agent));
    const previous = turn.querySelector(".agent-answer");
    if (previous) previous.replaceWith(answer);
    else turn.append(answer);
    if (follow) bottom();
  });
  function display(s?: Session, missed = false) {
    unavailable = missed;
    if (!shown || s?.id !== shown.id) {
      details.close();
      follow = true;
      down.hidden = true;
    }
    const top = body.scrollTop;
    head.hidden = !s;
    if (s) {
      name.textContent = name.title = s.title || agentName(s.agent);
      project.textContent = s.project;
      paint(info, [s.id, s.title, s.project, s.agent, s.branch, s.machine, s.last_active_at, s.resume_command], () =>
        metadata(s),
      );
    }
    shown = s;
    composer.show(s, missed);
    updateLocation();
    const latest = s?.messages?.at(-1);
    const pending = s && pendingText(latest, s.turns);
    const busy =
      s?.open && latest?.status !== "waiting_approval" && (s.continuation?.busy || latest?.status === "running");
    const changed = paint(
      body,
      [picked, s?.turns, s?.uploads, s?.agent, missed, pending, latest?.message_id, latest?.status, busy],
      () => {
        if (!s) {
          const label = !picked ? t("pickSession") : missed ? t("sessionGone") : t("loadingSession");
          return [tag("div", "lab-empty", {}, icon("square-terminal", 34), label)];
        }
        const sent = (text: string, id?: string, previews?: string[]) =>
          (id ? s.uploads?.[id] : undefined) ?? userMessage(text, previews);
        return [
          tag(
            "div",
            "agent-transcript",
            {},
            ...s.turns.map((turn) => {
              const time = turn.at;
              return tag(
                "section",
                "agent-turn",
                latest && turn.message_id === latest.message_id ? { "data-session-reply": "" } : {},
                turn.user && message(sent(turn.user, turn.message_id, turn.previews), time, "你"),
                turn.assistant && message(turn.assistant, time, agentName(s.agent)),
              );
            }),
            pending &&
              latest &&
              tag("section", "agent-turn", { "data-session-reply": "" }, message(sent(pending, latest.message_id), latest.created_at, "你")),
            busy &&
              !missed &&
              tag("div", "line agent-working", {}, icon("loader", 14), agentName(s.agent) + ui(" 正在处理…", " is working…")),
            !s.turns.length && !pending && !busy && note(t("noTurns")),
            missed && note(t("sessionGone")),
          ),
        ];
      },
    );
    preview(missed ? undefined : s, changed);
    if (changed) {
      if (follow) bottom();
      else body.scrollTop = top;
    }
    checkRead();
  }

  // 一次读取可能超过十秒，等这一轮读完再安排下一轮，避免慢电脑一直被新请求抢掉。
  let loading = false;
  let timer: number;
  async function load() {
    clearTimeout(timer);
    loading = true;
    const mine = ++generation,
      id = picked;
    requested = Date.now();
    await Promise.all([
      item<AppAgentSessionList>("remote", "").then((result) => {
        if (mine !== generation) return;
        lost = !result;
        if (result) data = result;
        drawList();
        updateLocation();
      }),
      id && id !== "new" &&
        item<Session>("remote", id).then((result) => {
          if (mine !== generation) return;
          const valid = result?.id === id;
          // 旧中枢仍会传原文。正文、复制和输入框菜单的引用都用同一份干净的回复。
          if (valid) {
            for (const turn of result.turns) if (turn.assistant) turn.assistant = assistantMessage(turn.assistant);
            result.turns = result.turns.filter((turn) => turn.user || turn.assistant);
          }
          display(valid ? result : shown, !valid);
        }),
    ]);
    if (mine !== generation) return;
    loading = false;
    timer = window.setTimeout(refresh, 10000);
  }
  function refresh() {
    if (requested && !document.hidden && !root.hidden && !loading) void load();
  }
  document.addEventListener("visibilitychange", refresh);
  localize(() => {
    if (requested) display(shown, unavailable);
  });
  return {
    root,
    list: sidebar.list,
    resume: () => picked === "new" ? "remote/new" :
      cursor.unread.has(shown ? targetOf(shown) : picked) ? "remote" : sessionPath(picked, loading || lost ? undefined : data?.sessions),
    updateUnread(instance: string | undefined, marks: [string, number][] | undefined, now: number) {
      const count = cursor.update(instance, marks, now).size;
      checkRead();
      return count;
    },
    show(id: string, filter?: number) {
      const changed = picked !== id;
      picked = id;
      reading.hidden = id === "new";
      start.root.hidden = !reading.hidden;
      drawList(filter);
      if (changed || !requested) display();
      if (id === "new" && changed) void start.open(startGroup);
      if (changed || (!loading && Date.now() - requested >= 10000)) void load();
    },
  };
}
