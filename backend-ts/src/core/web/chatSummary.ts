/// <reference lib="dom" />
import type { Board, BoardIssue } from "../packages/issues/issues.ts";
import type { AppSubjectRow } from "../../app/appSubjectsContract.ts";
import { answerSubject } from "./answerSubject.ts";
import {
  button,
  clockText,
  dayText,
  icon,
  note,
  paint,
  requestCard,
  spokenCard,
  tag,
  type Kid,
  type State,
} from "./dom.ts";
import { homeOf, issueQuestion } from "./homeRows.ts";
import { localize, t } from "./i18n.ts";
import { noticeCard } from "./noticeCard.ts";
import { dismissActions, snoozeButton } from "./snooze.ts";
import type { State as WebState } from "./state.ts";
import type { SubjectNotice } from "./subjectNotices.ts";
import {
  mergeUnknownActions,
  unknownActionCard,
  type MergedUnknownAction,
  type UnknownActionRow,
} from "./unknownActions.ts";

type SummaryTab = "decisions" | "checking" | "background";
type Question = AppSubjectRow["pending"][number];

type DecisionEntry =
  | { kind: "card"; key: string; rootKey: string; item: WebState["waiting"][number] }
  | { kind: "grant"; key: string; rootKey: string; item: WebState["grants"][number] }
  | { kind: "ask"; key: string; rootKey: string; item: WebState["asks"][number] }
  | { kind: "question"; key: string; rootKey: string; todo: WebState["todos"][number]; question?: Question }
  | { kind: "pick"; key: string; rootKey: string; todo: WebState["todos"][number] }
  | { kind: "issue"; key: string; rootKey: string; issue: BoardIssue & { dismissVersion?: string } }
  | { kind: "notice"; key: string; rootKey: string; notice: SubjectNotice; dismissVersion?: string };

interface BackgroundEntry {
  key: string;
  rootKey: string;
  title: string;
  meta: string;
  path?: string;
  cancelRef?: string;
  stopRef?: string;
}

export interface WebSummaryDeps {
  go: (to: string) => void;
  answer: (ref: string) => void;
  stop: (ref: string) => Promise<unknown>;
  post: (path: string, body: unknown) => Promise<boolean>;
  chatRoot: { scrollTop: number };
  onUnknownChanged?: () => void;
}

const detail = (text: string) => (text ? tag("div", "detail", {}, text) : null);
const issueRoot = (one: Pick<BoardIssue, "id" | "todo">) => (one.todo ? `todo:${one.todo}` : `issue:${one.id}`);

function buildSummary(s: State, now: number, unknownRows?: UnknownActionRow[]) {
  const boardIssues = (s.pages.find(page => page.id === "issues")?.view as Board | undefined)?.issues ?? [];
  const issueById = new Map(boardIssues.map(one => [one.id, one]));
  const home = homeOf(s, now);
  const questionMap = new Map((s.subjectQuestions ?? []).map(one => [one.subjectKey, one]));
  const decisionItems: DecisionEntry[] = [];

  for (const item of s.waiting) {
    if (item.kind !== "card") continue;
    decisionItems.push({ kind: "card", key: `action:${item.ref}`, rootKey: `action:${item.ref}`, item });
  }
  for (const item of s.grants) {
    if (item.state !== "card") continue;
    decisionItems.push({ kind: "grant", key: `grant:${item.ref}`, rootKey: `grant:${item.ref}`, item });
  }
  for (const item of s.asks) {
    decisionItems.push({ kind: "ask", key: `ask:${item.ref}`, rootKey: `ask:${item.ref}`, item });
  }
  for (const todo of home.questions) {
    const key = `todo:${todo.ref.slice(1)}:question`;
    const question = questionMap.get(key);
    if (s.subjectsVersion && !question) continue;
    decisionItems.push({ kind: "question", key, rootKey: `todo:${todo.ref.slice(1)}`, todo, question });
  }
  for (const todo of home.picking) {
    decisionItems.push({ kind: "pick", key: `todo:${todo.ref.slice(1)}:pickCommit`, rootKey: `todo:${todo.ref.slice(1)}`, todo });
  }
  for (const one of home.issues) {
    decisionItems.push({ kind: "issue", key: issueQuestion(one.id), rootKey: issueRoot(one), issue: one });
  }
  for (const notice of s.subjectNotices ?? []) {
    const rootKey = notice.session ? `session-card:${notice.session}` : notice.key;
    decisionItems.push({ kind: "notice", key: notice.key, rootKey, notice, dismissVersion: s.dismissible?.[notice.key] });
  }

  const decisionRoots = new Set(decisionItems.map(item => item.rootKey));
  const decisionCount = s.subjectCounts !== undefined ? s.subjectCounts.waiting : decisionRoots.size;

  const { open: checkingOpen, quiet: checkingQuiet } = mergeUnknownActions(s.waiting, unknownRows);
  const checkingRoots = new Set(checkingOpen.map(item => `action:${item.ref}`));

  const bgRoots = new Set<string>();
  const bgItems: BackgroundEntry[] = [];
  const allowBg = (rootKey: string) => !decisionRoots.has(rootKey) && !checkingRoots.has(rootKey) && !bgRoots.has(rootKey);

  for (const doing of home.doing) {
    const linked = doing.issue ? issueById.get(doing.issue) : undefined;
    const rootKey = linked ? issueRoot(linked) : doing.issue ? `issue:${doing.issue}` : `job:${doing.ref}`;
    if (!allowBg(rootKey)) continue;
    bgRoots.add(rootKey);
    bgItems.push({
      key: doing.ref,
      rootKey,
      title: doing.title,
      meta: [doing.ref, doing.note || t("working")].filter(Boolean).join(" · "),
      ...(doing.issue ? { path: `issues/${doing.issue}` } : {}),
      ...(doing.job ? { stopRef: doing.job } : {}),
    });
  }
  for (const todo of home.todos) {
    const id = todo.ref.slice(1);
    const rootKey = `todo:${id}`;
    if (!allowBg(rootKey)) continue;
    bgRoots.add(rootKey);
    const path = todo.watch ? `followup/${id}` : todo.takeover ? `takeover/${id}` : todo.sessionTask ? `watch/${id}` : undefined;
    bgItems.push({
      key: todo.ref,
      rootKey,
      title: todo.title,
      meta: [todo.ref, todo.nextAt ? t("lookAgain", `${dayText(todo.nextAt)} ${clockText(todo.nextAt)}`) : ""].filter(Boolean).join(" · "),
      ...(path ? { path } : {}),
      stopRef: todo.ref,
    });
  }
  for (const item of s.waiting) {
    if (item.kind !== "later" && item.kind !== "started") continue;
    const rootKey = `action:${item.ref}`;
    if (!allowBg(rootKey)) continue;
    bgRoots.add(rootKey);
    bgItems.push({
      key: item.ref,
      rootKey,
      title: item.text.split("\n", 1)[0] || item.ref,
      meta: item.kind === "later"
        ? (item.when || (item.dueAt ? t("autoAt", dayText(item.dueAt), clockText(item.dueAt)) : t("scheduled")))
        : t("working"),
      ...(item.kind === "later" ? { cancelRef: item.ref } : {}),
    });
  }
  let queued = 0;
  for (const one of boardIssues) {
    if (one.status !== "queued") continue;
    const rootKey = issueRoot(one);
    if (!allowBg(rootKey)) continue;
    bgRoots.add(rootKey);
    queued++;
  }
  const bgCount = bgItems.length + queued;
  const empty = decisionCount === 0 && decisionItems.length === 0 && checkingOpen.length === 0 && bgCount === 0;
  return {
    empty,
    decisions: { count: decisionCount, items: decisionItems, keys: decisionItems.map(item => item.key) },
    checking: { count: checkingOpen.length, items: checkingOpen, quiet: checkingQuiet },
    background: { count: bgCount, items: bgItems, queued },
  };
}

export function webChatSummary(deps: WebSummaryDeps) {
  const { go, answer, stop, post, chatRoot, onUnknownChanged } = deps;
  const seenKeys = new Set<string>();
  const root = tag("section", "lab-summary", { hidden: "" });
  const drawer = tag("div", "lab-summary-drawer", { hidden: "", role: "region" });
  const tabsBar = tag("div", "lab-summary-tabs", { role: "tablist" });
  const closeBtn = tag("button", "ds-icon-btn", { type: "button" }, icon("x", 14));
  const drawerHead = tag("header", "lab-summary-head", {}, tabsBar, closeBtn);
  const drawerBody = tag("div", "lab-summary-body");
  drawer.append(drawerHead, drawerBody);

  const bar = tag("div", "lab-summary-bar");
  const segHost = tag("div", "lab-summary-segs");
  const toggleLabel = tag("span", "lab-summary-toggle-label");
  const toggleIcon = tag("span", "lab-summary-toggle-icon");
  const toggle = tag("button", "lab-summary-toggle", { type: "button", "aria-expanded": "false" }, toggleLabel, toggleIcon);
  bar.append(segHost, toggle);
  root.append(drawer, bar);

  let open = false;
  let activeTab: SummaryTab = "decisions";
  let savedScroll: number | null = null;
  let lastState: State | undefined;
  let lastSummary: ReturnType<typeof buildSummary> | undefined;
  let lastDrawerKey = "";
  const decisionNodes = new Map<string, { sig: string; node: HTMLElement }>();
  const checkingNodes = new Map<string, { sig: string; node: HTMLElement }>();

  function hasUnseen(keys: string[]): boolean {
    for (const old of [...seenKeys]) if (!keys.includes(old)) seenKeys.delete(old);
    return keys.some(k => !seenKeys.has(k));
  }
  function markSeen(keys: string[]) {
    seenKeys.clear();
    for (const k of keys) seenKeys.add(k);
  }
  function patchNodes(host: HTMLElement, next: HTMLElement[]) {
    // 浏览器里原地对齐子节点，避免 replaceChildren 卸下未变动卡片导致焦点/草稿丢失。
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
  function syncToggle() {
    toggle.setAttribute("aria-expanded", String(open));
    toggleLabel.textContent = open ? t("summaryCollapse") : t("summaryView");
    toggleIcon.replaceChildren(icon(open ? "chevron-down" : "chevron-right", 14));
    drawer.ariaLabel = t("summaryView");
    closeBtn.title = closeBtn.ariaLabel = t("close");
  }
  function defaultTab(summary: ReturnType<typeof buildSummary>): SummaryTab {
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
    if (activeTab === "decisions") markSeen(lastSummary.decisions.keys);
    render();
  }
  function close() {
    if (!open) return;
    open = false;
    drawer.hidden = true;
    syncToggle();
    if (savedScroll !== null) {
      chatRoot.scrollTop = savedScroll;
      savedScroll = null;
    }
    renderBar();
  }
  toggle.onclick = () => { if (open) close(); else openDrawer(); };
  closeBtn.onclick = close;
  drawer.onkeydown = event => { if (event.key === "Escape") { event.stopPropagation(); close(); } };

  // 真实网页环境有 approvers 时不展示可执行同意按钮，避免越权假入口。
  const agree = (s: State, ref: string) => s.approvers ? null : button(t("approve"), () => post("card", { ref, ok: true }), { icon: "check", small: true });
  const elsewhere = (s: State) => s.approvers ? detail(s.approvers.length ? t("approveOn", s.approvers.join(t("listSeparator"))) : t("pairFirst")) : null;

  function renderDecision(s: State, entry: DecisionEntry): HTMLElement {
    if (entry.kind === "card") {
      const { item } = entry;
      const details = [detail(item.cause), detail(item.note), elsewhere(s), s.subjectsVersion ? snoozeButton(item.ref) : null];
      const actions = [agree(s, item.ref), button(t("decline"), () => post("card", { ref: item.ref, ok: false }), { icon: "x", small: true })];
      return item.said ? spokenCard(item.ref, item.said, item.text, details, actions) : requestCard(item.ref, "warn", t("approval"), item.text, details, actions);
    }
    if (entry.kind === "grant") {
      return requestCard(entry.item.ref, "warn", t("grantRequest"), entry.item.text, [elsewhere(s)], [
        agree(s, entry.item.ref), button(t("reject"), () => post("card", { ref: entry.item.ref, ok: false }), { icon: "x", small: true }),
      ]);
    }
    if (entry.kind === "ask") {
      return requestCard(entry.item.ref, "warn", t("webChange"), entry.item.text, [elsewhere(s)], [
        button(t("dismiss"), () => post("card", { ref: entry.item.ref, ok: false }), { icon: "x", small: true }),
      ]);
    }
    if (entry.kind === "question") {
      const { todo, question } = entry;
      if (todo.spoken && question) return spokenCard(todo.ref, todo.next, "", [answerSubject(question, () => stop(todo.ref))], []);
      return requestCard(todo.ref, "warn", t("askingYou"), todo.title,
        [todo.next ? detail(todo.next) : null, question ? answerSubject(question, () => stop(todo.ref)) : null],
        question ? [] : [
          button(t("answer"), async () => { close(); answer(`${todo.ref} ${todo.title}`); }, { small: true }),
          button(t("stop"), () => stop(todo.ref), { icon: "circle-stop", small: true }),
        ]);
    }
    if (entry.kind === "pick") {
      const { todo } = entry;
      return requestCard(todo.ref, "warn", t("watchPick"), todo.title, [note(todo.known), snoozeButton(`todo:${todo.ref.slice(1)}:pickCommit`)], [
        button(t("watchOpen"), async () => { close(); go(`watch/${todo.ref.slice(1)}`); }, { small: true }),
        button(t("stop"), () => stop(todo.ref), { icon: "circle-stop", small: true }),
      ]);
    }
    if (entry.kind === "issue") {
      const { issue } = entry;
      return requestCard(issue.ref, "warn", issue.project || t("needsYou"), issue.title, [issue.note ? detail(issue.note) : null], [
        button(t("answer"), async () => { close(); answer(`${issue.ref} ${issue.title}`); }, { small: true }),
        button(t("seeIssue"), async () => { close(); go(`issues/${issue.id}`); }, { small: true }),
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
    const isNew = !(open && activeTab === "decisions") && hasUnseen(summary.decisions.keys);
    const seg = (tab: SummaryTab, longKey: "summaryDecisions" | "summaryChecking" | "summaryBackground", shortKey: "summaryDecisionsShort" | "summaryCheckingShort" | "summaryBackgroundShort", count: number, dot = false) => {
      if (count <= 0) return null;
      const btn = tag("button", `lab-summary-seg${open && activeTab === tab ? " is-active" : ""}`, { type: "button", "data-tab": tab },
        dot ? tag("span", "lab-summary-dot", { "aria-hidden": "true" }) : null,
        tag("span", "lab-summary-long", {}, t(longKey)),
        tag("span", "lab-summary-short", {}, t(shortKey)),
        tag("strong", "lab-summary-count", {}, String(count)),
      );
      btn.onclick = () => { if (open && activeTab === tab) close(); else openDrawer(tab); };
      return btn;
    };
    paint(segHost, [summary.decisions.count, summary.checking.count, summary.background.count, isNew, open, activeTab], () => [
      seg("decisions", "summaryDecisions", "summaryDecisionsShort", summary.decisions.count, isNew),
      seg("checking", "summaryChecking", "summaryCheckingShort", summary.checking.count),
      seg("background", "summaryBackground", "summaryBackgroundShort", summary.background.count),
    ]);
    syncToggle();
  }

  function renderDrawer() {
    const s = lastState;
    const summary = lastSummary;
    if (!open || !s || !summary || summary.empty) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    const tabs: Array<[SummaryTab, string, number]> = [
      ["decisions", t("summaryDecisions"), summary.decisions.count],
      ["checking", t("summaryChecking"), summary.checking.count],
      ["background", t("summaryBackground"), summary.background.count],
    ];
    paint(tabsBar, [activeTab, tabs], () =>
      tabs.map(([id, label, count]) => {
        const b = tag("button", "lab-summary-tab", { type: "button", role: "tab", "aria-selected": String(activeTab === id) }, `${label} ${count}`);
        b.onclick = () => {
          activeTab = id;
          if (id === "decisions") markSeen(summary.decisions.keys);
          render();
        };
        return b;
      }),
    );

    const drawerKey = activeTab === "decisions"
      ? JSON.stringify([activeTab, summary.decisions.items, s.approvers, !!s.subjectsVersion])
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
        const sig = JSON.stringify([entry, s.approvers, !!s.subjectsVersion]);
        nextKeys.add(entry.key);
        const cached = decisionNodes.get(entry.key);
        if (cached && cached.sig === sig) {
          nodes.push(cached.node);
        } else {
          const node = renderDecision(s, entry);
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
        kids.push(tag("details", "lab-summary-quiet", {},
          tag("summary", "", {}, t("unknownQuietToggle", String(summary.checking.quiet.length))),
          tag("div", "lab-summary-quiet-list", {}, ...summary.checking.quiet.map(reuseUnknown)),
        ));
      }
      for (const key of [...checkingNodes.keys()]) if (!nextKeys.has(key)) checkingNodes.delete(key);
      if (kids.length) patchNodes(drawerBody, kids);
      else drawerBody.replaceChildren(note(t("summaryEmptyTab")));
      return;
    }

    const rows: HTMLElement[] = summary.background.items.map(item => {
      const titleNode = item.path
        ? (() => {
          const b = tag("button", "lab-home-name", { type: "button" }, item.title);
          b.onclick = () => { close(); go(item.path!); };
          return b;
        })()
        : tag("span", "lab-home-name", {}, item.title);
      const tail = item.cancelRef
        ? button(t("cancel"), () => post("cancel", { ref: item.cancelRef }), { icon: "x", danger: true, small: true })
        : item.stopRef
          ? button(t("stop"), () => stop(item.stopRef!), { icon: "circle-stop", small: true })
          : null;
      return tag("div", "lab-home-row", {}, tag("div", "", {}, titleNode, item.meta ? note(item.meta) : null), tail);
    });
    if (summary.background.queued > 0) {
      const link = tag("button", "lab-home-link", { type: "button" }, t("queuedMore", String(summary.background.queued)), icon("arrow-right", 13));
      link.onclick = () => { close(); go("issues"); };
      rows.push(tag("div", "lab-home-row", {}, link));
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
    else syncToggle();
  });

  return {
    root,
    drawer,
    get isOpen() { return open; },
    close,
    show(s: State, now: number, unknownRows?: UnknownActionRow[]) {
      lastState = s;
      lastSummary = buildSummary(s, now, unknownRows);
      if (lastSummary.empty && open) close();
      else if (open && activeTab === "decisions") markSeen(lastSummary.decisions.keys);
      render();
    },
  };
}
