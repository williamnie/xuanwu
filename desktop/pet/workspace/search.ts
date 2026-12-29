import type { AppAgentSessionList } from "../../../backend-ts/src/app/appSessionContract.ts";
import { tag, note, icon, type State } from "../../../backend-ts/src/core/web/dom.ts";
import { workspaceMatches } from "../../../backend-ts/src/core/web/workspace.ts";
import { machineName } from "../../../backend-ts/src/core/web/i18n.ts";
import { searchHistory } from "./history.ts";
import { agentName, targetOf } from "./agentList.ts";
import { matchSessions, sessionPath } from "./navigation.ts";
import { item } from "./client.ts";
import { mini, row, view, issues, projects, type Go } from "./views.ts";
import { ui } from "./ui.ts";

export function searchWorkspace(state: State, go: Go, jump: Parameters<typeof searchHistory>[3]) {
  if (document.querySelector("dialog[open]")) return;
  const query = tag("input", "ds-input", { type: "search", placeholder: ui("搜索项目、任务、会话和对话", "Search projects, tasks, sessions and chat") });
  const matches = tag("section", "matches");
  const modal: HTMLDialogElement = tag("dialog", "desk-dialog", {},
    tag("div", "line", {}, icon("search", 16), query, mini(ui("关闭", "Close"), "x", () => modal.close())), matches);
  const open = (target: string) => {
    modal.close();
    go(target);
  };
  // 一次打开只取一次会话列表，旧关键词的结果不能盖住下一次搜索。
  let sessions: Promise<AppAgentSessionList | undefined> | undefined;
  function searchSessions(q: string) {
    const box = tag("section");
    matches.append(box);
    setTimeout(async () => {
      if (!box.isConnected || !modal.open) return;
      const data = await (sessions ??= item<AppAgentSessionList>("remote", ""));
      if (!box.isConnected || !modal.open) return;
      if (!data) {
        sessions = undefined;
        box.append(note(ui("暂时读不到 Agent 会话", "Agent sessions unavailable")));
        return;
      }
      const hits = matchSessions(q, data.sessions);
      if (hits.length) box.append(tag("h3", "", {}, ui("Agent 会话", "Agent sessions")),
        ...hits.map(s => row(s.title || s.summary || agentName(s.agent), () => open(sessionPath(targetOf(s))),
          note([agentName(s.agent), s.project, machineName(s.machine)].filter(Boolean).join(" · ")))));
    }, 180);
  }
  query.oninput = () => {
    const q = query.value.trim();
    const local = workspaceMatches(q, issues(state), projects(state)?.projects ?? []);
    matches.replaceChildren();
    if (!q) matches.append(row(ui("回到对话", "Back to chat"), () => open("chat"), icon("message-circle", 14)));
    if (local.length) matches.append(tag("h3", "", {}, ui("任务与项目", "Tasks and projects")),
      ...local.map(r => row(r.title, () => open(r.path.replace("settings/projects/", "project/")), note(r.meta || ui("项目", "Project")))));
    if (q) {
      if (view(state, "remote")) searchSessions(q);
      matches.append(tag("h3", "", {}, ui("玄武对话", "Xuanwu chat")));
      searchHistory(modal, matches, q, jump);
    }
  };
  query.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing) matches.querySelector("button")?.click();
  };
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
  query.dispatchEvent(new Event("input"));
  query.focus();
}
