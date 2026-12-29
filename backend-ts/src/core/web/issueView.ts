/// <reference lib="dom" />
import type { BoardDetail, BoardIssue, Status } from "../packages/issues/issues.ts";
import { button, clockText, dayText, icon, type Kid, note, prose, tag } from "./dom.ts";
import { t, zh } from "./i18n.ts";
import { sheetTab, type SheetTab } from "./workspace.ts";
import { fileLink } from "./uploads.ts";

/** 一张 issue 的样子：看板右边的窄栏，和单独一页，两处摆的是同样的东西。 */
export const COLUMNS = [
  ["triage", "triage"], ["queued", "queue"], ["doing", "working"],
  ["needs_user", "needsYou"], ["done", "done"], ["cancelled", "cancelled"],
] as const;
export const author = (name: string) => name === zh.owner ? t("owner") : name === zh.brand ? t("brand") : name;
export const TONE: Record<Status, string> = { triage: "idle", queued: "idle", doing: "running", needs_user: "error", done: "ok", cancelled: "idle" };
export const THEN = { push: "pushAfter", deploy: "deployAfter" } as const;
export const can = (one: BoardIssue, to: Status) => to !== "doing" && to !== one.status && !(to === "queued" && (one.status === "done" || one.status === "cancelled")) && !(one.running && to !== "cancelled" && to !== "triage");
const WORD: Array<[Status, (one: BoardIssue) => string, string]> = [["queued", one => one.status === "doing" || one.status === "needs_user" ? t("rerun") : t("run"), "play"], ["done", () => t("markDone"), "check"], ["triage", one => one.running ? t("stopAndReturn") : t("returnTriage"), "pause"], ["cancelled", one => one.running ? t("stopAndCancel") : t("cancelIssue"), "x"]];

interface Shown { chosen?: SheetTab; choose(tab: SheetTab): void; chat(): void; chatLabel?: string; detail?: BoardDetail; missed: boolean; runs: HTMLElement | null; move(one: BoardIssue, to: Status): Promise<unknown>; reload(): Promise<unknown>; /** 收起，或者回看板。 */ close(): void; /** 单独打开。 */ expand(): void }

const iconButton = (name: string, label: string, act: () => void) => {
  const node = tag("button", "ds-icon-btn", { type: "button", "aria-label": label, title: label }, icon(name, 14));
  node.onclick = act;
  return node;
};
const block = (title: string, ...kids: Kid[]) => tag("section", "lab-section", {}, tag("h2", "ds-mono-label", {}, title), ...kids);
export const backTo = (act: () => void) => button(t("backToBoard"), async () => act(), { small: true });

export function issueView(one: BoardIssue, o: Shown, full: boolean): HTMLElement[] {
  const { detail } = o;
  const state = tag("div", "lab-actions", {}, tag("span", "ds-status-pill", { "data-tone": full && one.status === "needs_user" ? "warn" : TONE[one.status] }, t(COLUMNS.find(([id]) => id === one.status)![1])), one.job ? tag("span", "ds-mono-label", {}, one.job) : null);
  const facts = note([`${one.project}${one.machine === zh.localMachine ? "" : t("parenthetical", one.machine)}`, t("author", author(one.by)), one.agent && t("assignedTo", one.agent), one.speed && `${t("speed")} ${one.speed}`, one.then && t(THEN[one.then]), one.after.length && t("depends", one.after.join(t("listSeparator")))].filter(Boolean).join(t("comma")));
  const actions = tag("div", "lab-actions", {}, ...WORD.filter(([to]) => can(one, to)).map(([to, word, sign]) => button(word(one), () => o.move(one, to), { icon: sign, small: true })));
  const body = detail ? tag("section", "lab-section", {}, prose(detail.body), detail.files?.length ? tag("div", "lab-picks", { "aria-label": t("images") }, ...detail.files.map(fileLink)) : null)
    : tag("section", "lab-section", {}, note(o.missed ? t("issueFailed") : t("loadingIssue")), o.missed ? button(t("reload"), o.reload, { small: true }) : null);
  const result = detail?.result ? block(t("latestResult"), prose(detail.result)) : null;
  const commits = detail?.commits?.length ? block(t("commits"), ...detail.commits.map(({ hash, subject }) => tag("div", "lab-journal", {}, tag("code", "", {}, hash), tag("span", "", {}, subject)))) : null;
  const history = detail ? block(t("history"), ...detail.history.map(row => tag("div", "lab-journal", {}, tag("time", "ds-mono-label", {}, `${dayText(row.at)} ${clockText(row.at)}`), tag("span", "", {}, t("attributed", author(row.who), row.text))))) : null;
  const some = (...kids: Array<HTMLElement | null>) => kids.filter(kid => !!kid);
  if (full) {
    const tabs = tag("nav", "ds-tabs", { "aria-label": t("workInfo") });
    const main = tag("div", "lab-issue-main", {}, tabs);
    const available = { result: !!result, runs: !!o.runs, history: !!detail?.history.length };
    const selected = sheetTab(one.status, available, o.chosen);
    // 面板留在原位，切页时不销毁展开的执行步骤和滚动位置。
    const panes = [
      ["result", "workResult", result], ["runs", "workRuns", o.runs],
      ["body", "workBody", body], ["history", "workHistory", available.history ? history : null],
    ] as const;
    const choices = new Map<SheetTab, { tab: HTMLButtonElement; pane: HTMLElement }>();
    function switchTo(key: SheetTab) {
      for (const [id, { tab, pane }] of choices) {
        pane.hidden = id !== key;
        if (pane.hidden) tab.removeAttribute("aria-current"); else tab.setAttribute("aria-current", "page");
      }
    }
    for (const [id, label, pane] of panes) {
      if (!pane) continue;
      const tab = tag("button", "", { type: "button" }, t(label));
      tab.onclick = () => { o.choose(id); switchTo(id); };
      tabs.append(tab);
      main.append(pane);
      choices.set(id, { tab, pane });
    }
    switchTo(selected);
    const back = tag("button", "lab-home-link", { type: "button" }, icon("arrow-left", 14), t("board"));
    back.onclick = o.close;
    const chat = tag("button", "lab-home-link", { type: "button" }, icon("message-circle", 14), o.chatLabel ?? t("workChat"));
    chat.onclick = o.chat;
    return [
      tag("header", "lab-issue-bar", {}, back, tag("span", "", {}, one.project), tag("strong", "lab-issue-ref", {}, one.ref), chat),
      tag("div", "lab-issue-cols", {},
        tag("div", "lab-issue-top", {}, tag("h1", "", {}, one.title), one.note ? note(one.note) : null),
        block(t("next"), state, actions), main,
        tag("div", "lab-issue-rail", {}, block(t("workInfo"), facts, note(t("workUpdated", dayText(one.at) + " " + clockText(one.at)))), commits)),
    ];
  }
  return some(
    tag("section", "lab-section", {}, tag("div", "lab-row", {}, tag("div", "lab-row-main", {}, tag("strong", "lab-issue-ref", {}, one.ref), tag("div", "lab-row-title", {}, one.title)), iconButton("maximize-2", t("openIssue"), o.expand), iconButton("x", t("closeDetails"), o.close)),
      state, one.note ? note(one.note) : null, facts, actions),
    body, commits, result, o.runs, history);
}
