/// <reference lib="dom" />
import {
  button,
  icon,
  note,
  paint,
  requestCard,
  spokenCard,
  tag,
  type Kid,
  type State,
} from "../../../backend-ts/src/core/web/dom.ts";
import { answerSubject } from "../../../backend-ts/src/core/web/answerSubject.ts";
import { issueQuestion } from "../../../backend-ts/src/core/web/homeRows.ts";
import { localize, t } from "../../../backend-ts/src/core/web/i18n.ts";
import { noticeCard } from "../../../backend-ts/src/core/web/noticeCard.ts";
import { dismissActions, snoozeButton } from "../../../backend-ts/src/core/web/snooze.ts";
import { unknownActionCard, type MergedUnknownAction, type UnknownActionRow } from "../../../backend-ts/src/core/web/unknownActions.ts";
import {
  decisionTracker,
  summarizeChat,
  type ChatDecisionItem,
  type ChatSummary,
} from "./relatedTasks.ts";
import { ui } from "./ui.ts";
import { action, mini, row, spacer, type Go } from "./views.ts";

export type SummaryTab = "decisions" | "checking" | "background";

export interface SummaryBarDeps {
  go: Go;
  reply: (ref?: string) => void;
  stop: (ref: string) => Promise<unknown>;
  approve: (ref: string, version: string) => Promise<unknown>;
  post: (path: string, body: unknown) => Promise<boolean>;
  report: (message: string) => void;
  chatRoot: { scrollTop: number };
  onUnknownChanged?: () => void;
}

const detail = (text: string) => (text ? tag("div", "detail", {}, text) : null);

export function chatSummaryBar(deps: SummaryBarDeps) {
  const { go, reply, stop, approve, post, report, chatRoot, onUnknownChanged } = deps;
  const tracker = decisionTracker();
  const root = tag("section", "chat-summary", { hidden: "" });
  const drawer = tag("div", "chat-summary-drawer", { hidden: "", role: "region" });
  const tabsBar = tag("div", "chat-summary-tabs", { role: "tablist" });
  const drawerClose = mini(t("close"), "x", () => close());
  const drawerHead = tag("header", "chat-summary-head", {}, tabsBar, drawerClose);
  const drawerBody = tag("div", "chat-summary-body");
  drawer.append(drawerHead, drawerBody);

  const bar = tag("div", "chat-summary-bar");
  const segHost = tag("div", "chat-summary-segs");
  const toggleLabel = tag("span", "summary-toggle-label");
  const toggleIcon = tag("span", "summary-toggle-icon");
  const toggle = tag("button", "action chat-summary-toggle", { type: "button", "aria-expanded": "false" }, toggleLabel, toggleIcon);
  bar.append(segHost, spacer(), toggle);
  root.append(drawer, bar);

  let open = false;
  let activeTab: SummaryTab = "decisions";
  let savedScroll: number | null = null;
  let lastState: State | undefined;
  let lastSummary: ChatSummary | undefined;
  let lastDrawerKey = "";
  const decisionNodes = new Map<string, { sig: string; node: HTMLElement }>();
  const checkingNodes = new Map<string, { sig: string; node: HTMLElement }>();

  function patchNodes(host: HTMLElement, next: HTMLElement[]) {
    if (typeof host.insertBefore === "function" && host.childNodes && typeof host.childNodes.item === "function") {
      const keep = new Set<Node>(next);
      for (const existing of Array.from(host.childNodes)) {
        if (!keep.has(existing)) host.removeChild(existing);
      }
      for (let i = 0; i < next.length; i++) {
        const want = next[i];
        if (host.childNodes[i] !== want) host.insertBefore(want, host.childNodes[i] ?? null);
      }
      return;
    }
    host.replaceChildren(...next);
  }

  function syncToggleText() {
    toggle.setAttribute("aria-expanded", String(open));
    toggleLabel.textContent = open ? t("summaryCollapse") : t("summaryView");
    toggleIcon.replaceChildren(icon(open ? "chevron-down" : "chevron-right", 14));
    drawer.ariaLabel = t("summaryView");
    drawerClose.title = drawerClose.ariaLabel = t("close");
  }

  function defaultTab(summary: ChatSummary): SummaryTab {
    if (summary.decisions.count > 0 || summary.decisions.items.length > 0) return "decisions";
    if (summary.checking.count > 0 || summary.checking.quiet.length > 0) return "checking";
    return "background";
  }

  function openDrawer(tab?: SummaryTab) {
    if (!lastSummary || lastSummary.empty) return;
    if (!open) {
      savedScroll = chatRoot.scrollTop;
      open = true;
    }
    activeTab = tab ?? defaultTab(lastSummary);
    if (activeTab === "decisions") tracker.markSeen(lastSummary.decisions.keys);
    render();
  }

  function close() {
    if (!open) return;
    open = false;
    drawer.hidden = true;
    syncToggleText();
    if (savedScroll !== null) {
      chatRoot.scrollTop = savedScroll;
      savedScroll = null;
    }
    renderBar();
  }

  toggle.onclick = () => {
    if (open) close();
    else openDrawer();
  };
  drawer.onkeydown = (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      close();
    }
  };

  function agreeButton(s: State, paired: boolean, target: { ref: string; approvalVersion?: string }) {
    if (s.real && !paired) {
      return button(ui("配对本机", "Pair this Mac"), async () => go("pet"), {
        small: true,
        title: ui("配对后可在这里同意，也可用手机处理", "Pair this computer to approve here or use your phone."),
      });
    }
    const yes = button(
      t("approve"),
      async () => {
        if (!s.real) return post("card", { ref: target.ref, ok: true });
        if (!target.approvalVersion) {
          return report(ui("请刷新待办。如果仍无法确认，请更新中枢或在已配对的设备上处理。", "Refresh the inbox. If still unavailable, update the hub or approve on a paired device."));
        }
        await approve(target.ref, target.approvalVersion);
      },
      { icon: "check", small: true },
    );
    yes.classList.add("ds-btn--primary");
    return yes;
  }

  function renderDecision(s: State, paired: boolean, entry: ChatDecisionItem): HTMLElement {
    if (entry.kind === "card") {
      const { item } = entry;
      const details = [
        detail(item.note),
        item.cause && tag("details", "request-source", {}, tag("summary", "", {}, ui("查看来源", "View source")), detail(item.cause)),
      ];
      const actions = [
        agreeButton(s, paired, item),
        button(t("decline"), () => post("card", { ref: item.ref, ok: false }), { small: true }),
        s.subjectsVersion ? snoozeButton(item.ref) : null,
      ];
      return item.said
        ? spokenCard(item.ref, item.said, item.text, details, actions)
        : requestCard(item.ref, "warn", ui("待确认", "Needs review"), item.text, details, actions);
    }
    if (entry.kind === "grant") {
      const { item } = entry;
      return requestCard(item.ref, "warn", t("grantRequest"), item.text, [], [
        agreeButton(s, paired, item),
        button(t("reject"), () => post("card", { ref: item.ref, ok: false }), { icon: "x", small: true }),
      ]);
    }
    if (entry.kind === "ask") {
      const { item } = entry;
      return requestCard(item.ref, "warn", t("webChange"), item.text, [], [
        agreeButton(s, paired, item),
        button(t("dismiss"), () => post("card", { ref: item.ref, ok: false }), { icon: "x", small: true }),
      ]);
    }
    if (entry.kind === "question") {
      const { todo, question } = entry;
      if (todo.spoken && question) return spokenCard(todo.ref, todo.next, "", [answerSubject(question, () => stop(todo.ref))], []);
      return requestCard(
        todo.ref,
        "warn",
        t("askingYou"),
        todo.title,
        [todo.next && note(todo.next), question && answerSubject(question, () => stop(todo.ref))],
        question ? [] : [
          button(t("answer"), async () => { close(); reply(`${todo.ref} ${todo.title}`); }, { small: true }),
          button(t("stop"), () => stop(todo.ref), { icon: "circle-stop", small: true }),
        ],
      );
    }
    if (entry.kind === "pick") {
      const { todo } = entry;
      return requestCard(todo.ref, "warn", t("watchPick"), todo.title, [note(todo.known)], [
        button(t("watchOpen"), async () => { close(); go("watch/" + todo.ref.slice(1)); }, { small: true }),
        button(t("stop"), () => stop(todo.ref), { icon: "circle-stop", small: true }),
        snoozeButton(`todo:${todo.ref.slice(1)}:pickCommit`),
      ]);
    }
    if (entry.kind === "issue") {
      const { issue } = entry;
      return requestCard(issue.ref, "warn", issue.project || t("needsYou"), issue.title, [issue.note && note(issue.note)], [
        button(t("answer"), async () => { close(); reply(`${issue.ref} ${issue.title}`); }, { small: true }),
        button(t("seeIssue"), async () => { close(); go("issues/" + issue.id); }, { small: true }),
        ...dismissActions(issueQuestion(issue.id), issue.dismissVersion),
      ]);
    }
    return noticeCard(entry.notice, path => { close(); go(path); }, entry.dismissVersion);
  }

  function renderBar() {
    const summary = lastSummary;
    if (!summary || summary.empty) {
      root.hidden = true;
      return;
    }
    root.hidden = false;
    const hasNew = !(open && activeTab === "decisions") && tracker.update(summary.decisions.keys);
    const makeSeg = (tab: SummaryTab, longKey: "summaryDecisions" | "summaryChecking" | "summaryBackground", shortKey: "summaryDecisionsShort" | "summaryCheckingShort" | "summaryBackgroundShort", count: number, highlight = false) => {
      if (count <= 0) return null;
      const btn = tag(
        "button",
        "action summary-seg" + (open && activeTab === tab ? " is-active" : ""),
        { type: "button", "data-tab": tab },
        highlight ? tag("span", "summary-dot", { "aria-hidden": "true" }) : null,
        tag("span", "summary-long", {}, t(longKey)),
        tag("span", "summary-short", {}, t(shortKey)),
        tag("strong", "summary-count", {}, String(count)),
      );
      btn.onclick = () => {
        if (open && activeTab === tab) close();
        else openDrawer(tab);
      };
      return btn;
    };
    paint(segHost, [summary.decisions.count, summary.checking.count, summary.background.count, hasNew, open, activeTab], () => [
      makeSeg("decisions", "summaryDecisions", "summaryDecisionsShort", summary.decisions.count, hasNew),
      makeSeg("checking", "summaryChecking", "summaryCheckingShort", summary.checking.count),
      makeSeg("background", "summaryBackground", "summaryBackgroundShort", summary.background.count),
    ]);
    syncToggleText();
  }

  function renderDrawer() {
    const s = lastState;
    const summary = lastSummary;
    if (!open || !s || !summary || summary.empty) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    const paired = s.devices.some(d => d.kind === "pet" && !d.waiting);
    const tabs: Array<[SummaryTab, string, number]> = [
      ["decisions", t("summaryDecisions"), summary.decisions.count],
      ["checking", t("summaryChecking"), summary.checking.count],
      ["background", t("summaryBackground"), summary.background.count],
    ];
    paint(tabsBar, [activeTab, tabs], () =>
      tabs.map(([id, label, count]) => {
        const b = action(`${label} ${count}`, () => {
          activeTab = id;
          if (id === "decisions") tracker.markSeen(summary.decisions.keys);
          render();
        }, "", "summary-tab");
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(activeTab === id));
        return b;
      }),
    );

    const drawerKey = activeTab === "decisions"
      ? JSON.stringify([activeTab, summary.decisions.items, s.real, paired, !!s.subjectsVersion])
      : activeTab === "checking"
        ? JSON.stringify([activeTab, summary.checking])
        : JSON.stringify([activeTab, summary.background]);
    if (drawerKey === lastDrawerKey) return;
    lastDrawerKey = drawerKey;

    if (activeTab === "decisions") {
      if (!summary.decisions.items.length) {
        decisionNodes.clear();
        drawerBody.replaceChildren(note(t("summaryEmptyTab")));
        return;
      }
      const nextKeys = new Set<string>();
      const nodes: HTMLElement[] = [];
      for (const entry of summary.decisions.items) {
        const sig = JSON.stringify([entry, s.real, paired, !!s.subjectsVersion]);
        nextKeys.add(entry.key);
        const cached = decisionNodes.get(entry.key);
        if (cached && cached.sig === sig) {
          nodes.push(cached.node);
        } else {
          const node = renderDecision(s, paired, entry);
          decisionNodes.set(entry.key, { sig, node });
          nodes.push(node);
        }
      }
      for (const key of [...decisionNodes.keys()]) if (!nextKeys.has(key)) decisionNodes.delete(key);
      patchNodes(drawerBody, nodes);
      return;
    }

    if (activeTab === "checking") {
      const nextKeys = new Set<string>();
      const reuseUnknown = (item: MergedUnknownAction) => {
        const sig = JSON.stringify(item);
        nextKeys.add(item.ref);
        const cached = checkingNodes.get(item.ref);
        if (cached && cached.sig === sig) return cached.node;
        const node = unknownActionCard(item, onUnknownChanged);
        checkingNodes.set(item.ref, { sig, node });
        return node;
      };
      const kids: HTMLElement[] = summary.checking.items.map(reuseUnknown);
      if (summary.checking.quiet.length) {
        kids.push(
          tag("details", "summary-quiet", {},
            tag("summary", "", {}, t("unknownQuietToggle", String(summary.checking.quiet.length))),
            tag("div", "summary-quiet-list", {}, ...summary.checking.quiet.map(reuseUnknown)),
          ),
        );
      }
      for (const key of [...checkingNodes.keys()]) if (!nextKeys.has(key)) checkingNodes.delete(key);
      if (kids.length) patchNodes(drawerBody, kids);
      else drawerBody.replaceChildren(note(t("summaryEmptyTab")));
      return;
    }

    const rows: HTMLElement[] = summary.background.items.map(item => {
      const tail: Kid = item.cancelRef
        ? button(t("cancel"), () => post("cancel", { ref: item.cancelRef }), { icon: "x", danger: true, small: true })
        : note(item.label);
      if (item.path) return row(item.title, () => { close(); go(item.path!); }, tail, icon(item.icon, 15));
      return tag("div", "desk-row summary-static-row", {}, icon(item.icon, 15), tag("span", "cut", {}, item.title), spacer(), tail);
    });
    if (summary.background.queued > 0) {
      rows.push(row(t("queuedMore", String(summary.background.queued)), () => { close(); go("issues"); }, note(t("board")), icon("columns-3", 15)));
    }
    drawerBody.replaceChildren(...(rows.length ? rows : [note(t("summaryEmptyTab"))]));
  }

  function render() {
    renderBar();
    renderDrawer();
  }

  localize(() => {
    lastDrawerKey = "";
    decisionNodes.clear();
    checkingNodes.clear();
    if (lastState) render();
    else syncToggleText();
  });

  return {
    root,
    drawer,
    get isOpen() { return open; },
    close,
    show(s: State, now: number, unknownRows?: UnknownActionRow[]) {
      lastState = s;
      lastSummary = summarizeChat(s, now, unknownRows);
      if (lastSummary.empty && open) close();
      else if (open && activeTab === "decisions") tracker.markSeen(lastSummary.decisions.keys);
      render();
    },
  };
}
