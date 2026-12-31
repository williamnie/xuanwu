import { ui } from "./ui.ts";
import type { Board, BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import { homeOf, issueQuestion } from "../../../backend-ts/src/core/web/homeRows.ts";
import type { SubjectNotice } from "../../../backend-ts/src/core/web/subjectNotices.ts";
import type { State } from "../../../backend-ts/src/core/web/state.ts";
import {
  mergeUnknownActions,
  type MergedUnknownAction,
  type UnknownActionRow,
} from "../../../backend-ts/src/core/web/unknownActions.ts";
import type { AppSubjectRow } from "../../../backend-ts/src/app/appSubjectsContract.ts";

type TaskLink = { title: string; path: string; label: string; icon: string };
type Question = AppSubjectRow["pending"][number];

export type ChatDecisionItem =
  | { kind: "card"; key: string; rootKey: string; item: State["waiting"][number] }
  | { kind: "grant"; key: string; rootKey: string; item: State["grants"][number] }
  | { kind: "ask"; key: string; rootKey: string; item: State["asks"][number] }
  | { kind: "question"; key: string; rootKey: string; todo: State["todos"][number]; question?: Question }
  | { kind: "pick"; key: string; rootKey: string; todo: State["todos"][number] }
  | { kind: "issue"; key: string; rootKey: string; issue: BoardIssue & { dismissVersion?: string } }
  | { kind: "notice"; key: string; rootKey: string; notice: SubjectNotice; dismissVersion?: string };

export interface ChatBackgroundItem {
  key: string;
  rootKey: string;
  title: string;
  label: string;
  icon: string;
  path?: string;
  cancelRef?: string;
  stopRef?: string;
}

export interface ChatSummary {
  empty: boolean;
  urgent: State["waiting"];
  decisions: { count: number; items: ChatDecisionItem[]; keys: string[] };
  checking: { count: number; items: MergedUnknownAction[]; quiet: MergedUnknownAction[] };
  background: { count: number; items: ChatBackgroundItem[]; queued: number };
}

export function helperLabel(kind: string) {
  return kind === "code_look" ? ui("只读调查", "Read-only review") : kind === "agent" ? ui("辅助任务", "Helper task") : "";
}

/** 执行器退出后，核实仍在原来的 Issue 上继续。只凭编号合并，并遵守忽略记录。 */
export function relatedTasks(
  jobs: State["jobs"],
  issues: BoardIssue[],
  dismissible?: State["dismissible"],
): TaskLink[] {
  const active = new Set(jobs.map((job) => job.ref));
  const linked = new Set<string>();
  const rows: TaskLink[] = [];
  for (const issue of issues) {
    if (issue.status !== "doing" && issue.status !== "needs_user") continue;
    if (issue.status === "needs_user" && dismissible && !dismissible[issueQuestion(issue.id)]) continue;
    if (issue.job) linked.add(issue.job);
    const waiting = issue.status === "needs_user";
    const state = waiting
      ? ui("等你处理", "Needs you")
      : issue.job && active.has(issue.job)
        ? issue.agent || ui("执行中", "Running")
        : /验收|核实|复查/.test(issue.note)
          ? ui("验收中", "Verifying")
          : ui("跟进中", "Following up");
    rows.push({
      title: issue.title,
      path: "issues/" + issue.id,
      label: issue.ref + " · " + state,
      icon: waiting ? "message-circle-more" : "square-kanban",
    });
  }
  for (const job of jobs) {
    if (linked.has(job.ref) || !/code|agent/i.test(job.kind)) continue;
    const helper = helperLabel(job.kind);
    rows.push({
      title: job.task,
      path: "focus/" + job.ref,
      label: helper || ui("执行中", "Running"),
      icon: helper ? "search" : "square-terminal",
    });
  }
  return rows;
}

const issueRoot = (issue: Pick<BoardIssue, "id" | "todo">) => (issue.todo ? `todo:${issue.todo}` : `issue:${issue.id}`);

/** 按事项归并桌面对话底部的待决定、核对中与后台工作，保证同一事项不跨类别重复计数。 */
export function summarizeChat(s: State, now: number, unknownRows?: UnknownActionRow[]): ChatSummary {
  const boardIssues = (s.pages.find(page => page.id === "issues")?.view as Board | undefined)?.issues ?? [];
  const issueById = new Map(boardIssues.map(one => [one.id, one]));
  const jobByRef = new Map(s.jobs.map(one => [one.ref, one]));
  const home = homeOf(s, now);
  const urgent = s.waiting.filter(item => item.kind === "countdown" || item.kind === "held");

  const questionMap = new Map((s.subjectQuestions ?? []).map(one => [one.subjectKey, one]));
  const decisionItems: ChatDecisionItem[] = [];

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
    const key = `todo:${todo.ref.slice(1)}:pickCommit`;
    decisionItems.push({ kind: "pick", key, rootKey: `todo:${todo.ref.slice(1)}`, todo });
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
  const bgItems: ChatBackgroundItem[] = [];
  const canAddBg = (rootKey: string) => !decisionRoots.has(rootKey) && !checkingRoots.has(rootKey) && !bgRoots.has(rootKey);

  for (const doing of home.doing) {
    const linked = doing.issue ? issueById.get(doing.issue) : undefined;
    const rootKey = linked ? issueRoot(linked) : doing.issue ? `issue:${doing.issue}` : `job:${doing.ref}`;
    if (!canAddBg(rootKey)) continue;
    bgRoots.add(rootKey);
    const job = doing.job ? jobByRef.get(doing.job) : undefined;
    const helper = job ? helperLabel(job.kind) : "";
    const statusText = linked
      ? job
        ? linked.agent || ui("执行中", "Running")
        : /验收|核实|复查/.test(linked.note)
          ? ui("验收中", "Verifying")
          : ui("跟进中", "Following up")
      : helper || doing.note || ui("执行中", "Running");
    bgItems.push({
      key: doing.ref,
      rootKey,
      title: doing.title,
      label: linked ? `${linked.ref} · ${statusText}` : statusText,
      icon: linked ? "square-kanban" : helper ? "search" : "square-terminal",
      path: doing.issue ? `issues/${doing.issue}` : `focus/${doing.ref}`,
      ...(doing.job ? { stopRef: doing.job } : {}),
    });
  }

  for (const todo of home.todos) {
    const id = todo.ref.slice(1);
    const rootKey = `todo:${id}`;
    if (!canAddBg(rootKey)) continue;
    bgRoots.add(rootKey);
    const path = todo.watch
      ? `followup/${id}`
      : todo.takeover
        ? `takeover/${id}`
        : todo.sessionTask
          ? `watch/${id}`
          : `focus/${todo.ref}`;
    bgItems.push({
      key: todo.ref,
      rootKey,
      title: todo.title,
      label: todo.waiting ? ui("等待跟进", "Waiting") : ui("跟进中", "Following up"),
      icon: todo.waiting ? "clock-3" : "list-checks",
      path,
      stopRef: todo.ref,
    });
  }

  for (const item of s.waiting) {
    if (item.kind !== "later" && item.kind !== "started") continue;
    const rootKey = `action:${item.ref}`;
    if (!canAddBg(rootKey)) continue;
    bgRoots.add(rootKey);
    bgItems.push({
      key: item.ref,
      rootKey,
      title: item.text.split("\n", 1)[0] || item.ref,
      label: item.kind === "later" ? item.when || ui("已排期", "Scheduled") : ui("执行中", "In progress"),
      icon: item.kind === "later" ? "clock-3" : "loader",
      ...(item.kind === "later" ? { cancelRef: item.ref } : {}),
    });
  }

  let queued = 0;
  for (const one of boardIssues) {
    if (one.status !== "queued") continue;
    const rootKey = issueRoot(one);
    if (!canAddBg(rootKey)) continue;
    bgRoots.add(rootKey);
    queued++;
  }

  const backgroundCount = bgItems.length + queued;
  const empty = decisionCount === 0 && decisionItems.length === 0 && checkingOpen.length === 0 && backgroundCount === 0;
  return {
    empty,
    urgent,
    decisions: { count: decisionCount, items: decisionItems, keys: decisionItems.map(item => item.key) },
    checking: { count: checkingOpen.length, items: checkingOpen, quiet: checkingQuiet },
    background: { count: backgroundCount, items: bgItems, queued },
  };
}

/** 只有新决定出现时才提醒主人，后台和核对数字变化不触发红点。 */
export function decisionTracker() {
  const seen = new Set<string>();
  return {
    update(keys: string[]): boolean {
      for (const existing of [...seen]) if (!keys.includes(existing)) seen.delete(existing);
      return keys.some(key => !seen.has(key));
    },
    markSeen(keys: string[]): void {
      seen.clear();
      for (const key of keys) seen.add(key);
    },
  };
}
