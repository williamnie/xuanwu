/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { AppAgentSession, AppAgentSessionList, AppAgentSessionSummary, AppSessionMessage } from "../../app/appSessionContract.ts";
import type { ProjectsView } from "../packages/projects/projects.ts";
import { button, clockText, dayText, icon, type Kid, note, paint, prose, tag } from "./dom.ts";
import { localize, t } from "./i18n.ts";
import { reviewRequestPanel, subject, subjectError, submitIntent } from "./reviewPanel.ts";
import { watchRequestPanel } from "./sessionWatch.ts";
import { takeoverRequestPanel } from "./takeover.ts";

interface Tools { list(): Promise<AppAgentSessionList | undefined>; one(id: string): Promise<AppAgentSession | undefined>; projects(): ProjectsView | undefined; go(to: string): void }
/** 开着这一页时，隔这么久再问一遍各台电脑。 */
const AGAIN = 10_000;
const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", pi: "Pi", antigravity: "Antigravity" };
const nameOf = (agent: string) => NAMES[agent] ?? agent;
const when = (iso: string) => { const at = Date.parse(iso); return `${dayText(at)} ${clockText(at)}`; };

/** 主人自己的会话，发话只送给打开的这一个。 */
export function sessionsPanel(tools: Tools) {
  const root = tag("section", "lab-sessions"), rows = tag("div", "lab-session-rows"), reading = tag("article", "lab-session");
  const search = tag("input", "ds-input", { type: "search", maxlength: "200" });
  const machines = tag("select", "ds-input");
  const projects = tag("select", "ds-input", { hidden: "" });
  root.append(tag("div", "lab-session-list", {}, search, machines, projects, rows), reading);
  let list: AppAgentSessionSummary[] | undefined, one: AppAgentSession | undefined, picked = "", missed = false, lost = false, asked = 0, turn = 0;
  let reviewKey = "", review: HTMLElement | undefined, watch: HTMLElement | undefined, takeover: HTMLElement | undefined;
  let composerKey = "", composer: ReturnType<typeof sessionReply> | undefined;

  async function load(): Promise<void> {
    const mine = ++turn, id = picked;
    asked = Date.now();
    await Promise.all([
      tools.list().then(got => { if (mine !== turn) return; lost = !got; if (got) list = got.sessions; drawList(); }),
      id && tools.one(id).then(got => { if (mine !== turn || id !== picked) return; missed = !got; if (got) one = got; drawOne(); }),
    ]);
  }
  setInterval(() => { if (root.isConnected && !root.hidden && !document.hidden && Date.now() - asked >= AGAIN) void load(); }, 1000);

  const machineOf = (row: AppAgentSessionSummary) => row.machine_key ?? row.machine;
  const groupOf = (row: AppAgentSessionSummary) => row.asking ? "sessionAsking" : row.busy ? "sessionRunning" : "sessionStopped";
  function drawList(): void {
    const words = search.value.trim().toLowerCase();
    const selected = machines.value;
    const available = new Map(list?.map(row => [machineOf(row), row.machine]));
    if (paint(machines, [...available, t("sessionAllMachines")], () => [
      tag("option", "", { value: "" }, t("sessionAllMachines")),
      ...[...available].map(([id, name]) => tag("option", "", { value: id }, [...available.values()].filter(value => value === name).length > 1 ? `${name} · ${id.slice(0, 8)}` : name)),
    ]) && available.has(selected)) machines.value = selected;
    const projectList = tools.projects()?.projects.filter(row => !row.hidden) ?? [], currentProject = projects.value;
    projects.hidden = !projectList.length;
    if (paint(projects, [projectList, t("allProjects"), t("otherProjects")], () => [
      tag("option", "", { value: "" }, t("allProjects")),
      ...projectList.map(row => tag("option", "", { value: String(row.id) }, row.name)),
      tag("option", "", { value: "other" }, t("otherProjects")),
    ]) && [...projects.options].some(option => option.value === currentProject)) projects.value = currentProject;
    const hits = list?.filter(row => (!machines.value || machineOf(row) === machines.value) &&
      (projects.hidden || !projects.value || (row.project_id ? String(row.project_id) : "other") === projects.value) &&
      [row.title, row.project, row.machine, nameOf(row.agent)].some(text => text.toLowerCase().includes(words)));
    const filtered = !!(words || machines.value || (!projects.hidden && projects.value));
    paint(rows, [hits, picked, lost, filtered, t("sessions")], (): Kid[] => [
      lost ? note(t("sessionsFailed")) : null,
      ...(hits ? hits.length ? (["sessionAsking", "sessionRunning", "sessionStopped"] as const).flatMap(group => {
        const grouped = hits.filter(row => groupOf(row) === group);
        if (!grouped.length) return [];
        return [note(t(group)), ...grouped.map(row => {
        const target = row.subject_key ?? row.id;
        const node = tag("button", "lab-session-row", { type: "button", ...(target === picked ? { "aria-current": "true" } : {}) },
          tag("span", "lab-session-head", {}, tag("span", "ds-mono-label", {}, `${nameOf(row.agent)} · ${row.project}`),
            row.open ? null : tag("span", "ds-status-pill", { "data-tone": "idle" }, t("sessionEnded"))),
          tag("strong", "", {}, row.title), row.summary ? tag("span", "lab-session-said", {}, row.summary) : null,
          tag("small", "", {}, `${row.machine} · ${when(row.last_active_at)}`));
        node.onclick = () => tools.go(`remote/${encodeURIComponent(target)}`);
        return node;
        })];
      }) : [note(filtered ? t("noMatchingSessions") : t("noSessions"))] : lost ? [] : [note(t("loadingSessions"))]),
    ]);
  }
  function drawOne(): void {
    root.dataset.open = String(!!picked);
    const shown = one?.id === picked ? one : undefined;
    const key = shown?.subject_key ?? "";
    if (key !== reviewKey) {
      reviewKey = key;
      review = key ? reviewRequestPanel(key, id => tools.go(`review/${id}`)) : undefined;
      watch = key ? watchRequestPanel(key, tools.go) : undefined;
      takeover = key ? takeoverRequestPanel(key, () => one?.subject_key === key ? one.version : undefined, tools.go) : undefined;
    }
    if (key !== composerKey) { composerKey = key; composer = key ? sessionReply(key, load) : undefined; }
    composer?.show(missed ? undefined : shown);
    const fresh = reading.dataset.id !== picked || !reading.querySelector(".lab-turn");
    // 停在底下的跟着往下走，翻上去看的不动。
    const low = fresh || reading.scrollHeight - reading.scrollTop - reading.clientHeight < 40, top = reading.scrollTop;
    const back = () => { const node = button(t("backToList"), async () => tools.go("remote"), { small: true }); node.classList.add("lab-session-back"); return node; };
    const changed = paint(reading, [picked, shown && { ...shown, continuation: undefined, messages: undefined, version: undefined }, missed], (): Kid[] => {
      if (!picked) return [tag("div", "lab-empty", {}, icon("square-terminal", 34), tag("p", "", {}, t("pickSession")))];
      if (!shown) return [tag("header", "lab-session-top", {}, back(), note(missed ? t("sessionGone") : t("loadingSession")))];
      return [
        tag("header", "lab-session-top", {}, back(), tag("h1", "", {}, shown.title),
          note([nameOf(shown.agent), shown.project, shown.branch, shown.machine].filter(Boolean).join(" · ")),
          tag("div", "lab-actions", {}, tag("code", "lab-code", {}, shown.resume_command), button(t("copy"), () => navigator.clipboard.writeText(shown.resume_command), { small: true })),
          missed ? note(t("sessionGone")) : null),
        review, watch, takeover,
        ...shown.turns.map(row => tag("section", "lab-turn", {}, tag("time", "ds-mono-label", {}, when(row.at)),
          row.user ? tag("div", "lab-turn-said", { "data-who": "owner" }, tag("span", "ds-mono-label", {}, t("owner")), prose(row.user)) : null,
          row.assistant ? tag("div", "lab-turn-said", {}, tag("span", "ds-mono-label", {}, nameOf(shown.agent)), prose(row.assistant)) : null)),
        shown.turns.length ? null : note(t("noTurns")), composer?.root,
      ];
    });
    reading.dataset.id = picked;
    if (changed) reading.scrollTop = low && shown ? reading.scrollHeight : top;
  }
  search.oninput = drawList;
  machines.onchange = drawList;
  projects.onchange = drawList;
  localize(() => {
    root.ariaLabel = t("sessions");
    search.placeholder = search.ariaLabel = t("searchSessions");
    machines.ariaLabel = t("sessionAllMachines");
    projects.ariaLabel = t("filterProjects");
    drawList();
    drawOne();
  });
  return { root, side: tag("div"), open: () => false, show(_view: unknown, id: string): void {
    if (id === picked && Date.now() - asked < AGAIN) return;
    if (id !== picked) { picked = id; missed = false; }
    drawList();
    drawOne();
    void load();
  } };
}

function sessionReply(subjectKey: string, reload: () => Promise<void>) {
  const input = tag("textarea", "ds-input", { rows: "3", maxlength: "4000" });
  const label = tag("span", "ds-mono-label"), status = note(""), result = note("");
  status.setAttribute("role", "status");
  let active: AppAgentSession | undefined, bound = "", sending = false, accepted = "";
  const send = tag("button", "ds-btn ds-btn--sm", { type: "button" });
  send.onclick = async () => {
    if (!active?.version || bound !== active.version || !input.value.trim() || sending) return;
    sending = true;
    status.textContent = "";
    refresh();
    const payload = { op: "replySession", subjectKey, version: bound, text: input.value };
    try {
      accepted = await submitIntent(subjectKey, payload, async requestId => {
        const receipt = await subject<{ result: AppSessionMessage }>("/api/subject", { ...payload, requestId });
        if (!receipt?.result?.message_id || receipt.result.client_message_id !== requestId) throw new Error();
        return receipt.result.message_id;
      });
      input.value = "";
      bound = "";
      await reload();
    } catch (error) { status.textContent = subjectError(error); }
    finally { sending = false; refresh(); }
  };
  const explanation = note("");
  const root = tag("section", "lab-turn", {}, tag("label", "lab-field", {}, label, input), explanation, send, status, result);
  function refresh() {
    const latest = active?.messages?.at(-1);
    const changed = !!bound && bound !== active?.version;
    const occupied = latest && !["completed", "failed"].includes(latest.status);
    input.disabled = sending || !active?.open || !active?.version;
    send.disabled = input.disabled || changed || !active?.continuation?.can_reply || !input.value.trim() || !!occupied;
    result.textContent = changed ? t("sessionReplyChanged")
      : latest?.status === "waiting_approval" ? t("sessionReplyApproval")
      : latest?.reason ?? (occupied ? t("sessionReplyQueued") : latest?.status === "completed" ? t("sessionReplyDone")
        : accepted && !latest ? t("sessionReplyQueued") : !active?.continuation?.can_reply ? active?.continuation?.reason ?? t("sessionReplyUnavailable") : "");
  }
  input.oninput = () => {
    if (!input.value.trim()) bound = "";
    else bound ||= active?.version ?? "";
    refresh();
  };
  localize(() => {
    label.textContent = t("sessionReplyLabel");
    explanation.textContent = t("sessionReplyScope");
    send.textContent = t("sessionReplySend");
  });
  return { root, show(one: AppAgentSession | undefined) { active = one; refresh(); } };
}
