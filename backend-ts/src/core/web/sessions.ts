/// <reference lib="dom" />
import type { AppAgentSession, AppAgentSessionList, AppAgentSessionSummary } from "../../app/appSessionContract.ts";
import { button, clockText, dayText, icon, type Kid, note, paint, prose, tag } from "./dom.ts";
import { localize, t } from "./i18n.ts";
import { reviewRequestPanel } from "./reviewPanel.ts";

interface Tools { list(): Promise<AppAgentSessionList | undefined>; one(id: string): Promise<AppAgentSession | undefined>; go(to: string): void }
/** 开着这一页时，隔这么久再问一遍各台电脑。 */
const AGAIN = 10_000;
const NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", pi: "Pi", antigravity: "Antigravity" };
const nameOf = (agent: string) => NAMES[agent] ?? agent;
const when = (iso: string) => { const at = Date.parse(iso); return `${dayText(at)} ${clockText(at)}`; };

/** 主人自己开的 Codex、Claude 会话：左边一份名单，右边看说了什么。只看，不从这里说话。 */
export function sessionsPanel(tools: Tools) {
  const root = tag("section", "lab-sessions"), rows = tag("div", "lab-session-rows"), reading = tag("article", "lab-session");
  const search = tag("input", "ds-input", { type: "search", maxlength: "200" });
  root.append(tag("div", "lab-session-list", {}, search, rows), reading);
  let list: AppAgentSessionSummary[] | undefined, one: AppAgentSession | undefined, picked = "", missed = false, lost = false, asked = 0, turn = 0;
  let reviewKey = "", review: HTMLElement | undefined;

  async function load(): Promise<void> {
    const mine = ++turn, id = picked;
    asked = Date.now();
    await Promise.all([
      tools.list().then(got => { if (mine !== turn) return; lost = !got; if (got) list = got.sessions; drawList(); }),
      id && tools.one(id).then(got => { if (mine !== turn || id !== picked) return; missed = !got; if (got) one = got; drawOne(); }),
    ]);
  }
  setInterval(() => { if (root.isConnected && !root.hidden && !document.hidden && Date.now() - asked >= AGAIN) void load(); }, 1000);

  const pill = (row: { open: boolean; asking?: boolean }) => row.asking ? tag("span", "ds-status-pill", { "data-tone": "error" }, t("sessionAsking"))
    : tag("span", "ds-status-pill", { "data-tone": "idle" }, row.open ? t("sessionOpen") : t("sessionEnded"));
  function drawList(): void {
    const words = search.value.trim().toLowerCase();
    const hits = list?.filter(row => [row.title, row.project, row.machine, nameOf(row.agent)].some(text => text.toLowerCase().includes(words)));
    paint(rows, [hits, picked, lost, !!words], (): Kid[] => [
      lost ? note(t("sessionsFailed")) : null,
      ...(hits ? hits.length ? hits.map(row => {
        const target = row.subject_key ?? row.id;
        const node = tag("button", "lab-session-row", { type: "button", ...(target === picked ? { "aria-current": "true" } : {}) },
          tag("span", "lab-session-head", {}, tag("span", "ds-mono-label", {}, `${nameOf(row.agent)} · ${row.project}`), pill(row)),
          tag("strong", "", {}, row.title), row.summary ? tag("span", "lab-session-said", {}, row.summary) : null,
          tag("small", "", {}, `${row.machine} · ${when(row.last_active_at)}`));
        node.onclick = () => tools.go(`remote/${encodeURIComponent(target)}`);
        return node;
      }) : [note(words ? t("noMatches") : t("noSessions"))] : lost ? [] : [note(t("loadingSessions"))]),
    ]);
  }
  function drawOne(): void {
    root.dataset.open = String(!!picked);
    const shown = one?.id === picked ? one : undefined;
    const key = shown?.subject_key ?? "";
    if (key !== reviewKey) { reviewKey = key; review = key ? reviewRequestPanel(key, id => tools.go(`review/${id}`)) : undefined; }
    const fresh = reading.dataset.id !== picked || !reading.querySelector(".lab-turn");
    // 停在底下的跟着往下走，翻上去看的不动。
    const low = fresh || reading.scrollHeight - reading.scrollTop - reading.clientHeight < 40, top = reading.scrollTop;
    const back = () => { const node = button(t("backToList"), async () => tools.go("remote"), { small: true }); node.classList.add("lab-session-back"); return node; };
    const changed = paint(reading, [picked, shown && { ...shown, continuation: undefined, messages: undefined }, missed], (): Kid[] => {
      if (!picked) return [tag("div", "lab-empty", {}, icon("square-terminal", 34), tag("p", "", {}, t("pickSession")))];
      if (!shown) return [tag("header", "lab-session-top", {}, back(), note(missed ? t("sessionGone") : t("loadingSession")))];
      return [
        tag("header", "lab-session-top", {}, back(), tag("h1", "", {}, shown.title),
          note([nameOf(shown.agent), shown.project, shown.branch, shown.machine].filter(Boolean).join(" · ")),
          tag("div", "lab-actions", {}, tag("code", "lab-code", {}, shown.resume_command), button(t("copy"), () => navigator.clipboard.writeText(shown.resume_command), { small: true })),
          note(t("sessionReadOnly")), missed ? note(t("sessionGone")) : null),
        review,
        ...shown.turns.map(row => tag("section", "lab-turn", {}, tag("time", "ds-mono-label", {}, when(row.at)),
          row.user ? tag("div", "lab-turn-said", { "data-who": "owner" }, tag("span", "ds-mono-label", {}, t("owner")), prose(row.user)) : null,
          row.assistant ? tag("div", "lab-turn-said", {}, tag("span", "ds-mono-label", {}, nameOf(shown.agent)), prose(row.assistant)) : null)),
        shown.turns.length ? null : note(t("noTurns")),
      ];
    });
    reading.dataset.id = picked;
    if (changed) reading.scrollTop = low && shown ? reading.scrollHeight : top;
  }
  search.oninput = drawList;
  localize(() => {
    root.ariaLabel = t("sessions");
    search.placeholder = search.ariaLabel = t("searchSessions");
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
