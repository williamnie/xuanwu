import type { RunnerDatabase } from "../db/database.ts";
import { getActionProposal, listActionProposals } from "../db/repositories/pi/actionProposals.ts";
import { getAttentionInboxItem } from "../db/repositories/intakeRuns.ts";
import { getInboxDecisionByProposal } from "../db/repositories/inbox/inboxDecisions.ts";
import { readInboxPersonalItems } from "../http/work/commandCenterInboxItems.ts";
import { readInboxAttention } from "../http/work/commandCenterApi.attentionDetails.ts";
import { commandCenterSectionReaders } from "../http/work/commandCenterApi.ts";
import { commandCenterInboxReaders } from "../http/work/commandCenterInbox.ts";
import { listBriefs } from "../pi/briefs/briefs.ts";
import type { AppCard, AppFeedItem, AppFeedPage } from "./appContract.ts";
import { getIssue } from "../db/repositories/issues.ts";
import { proposalCardId } from "./cardIdentity.ts";

export type CardTarget = { kind: "proposal" | "todo" | "attention" | "work" | "handoff" | "review" | "engineering"; id: string; issueId?: number; revision?: number; reviewKind?: "acceptance" | "decision" | "risk_acceptance" };
export type ProjectedFeed = { page: AppFeedPage; targets: Map<string, CardTarget> };
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const str = (value: unknown) => typeof value === "string" ? value : "";
const secondary: AppCard["secondary"] = [
  { label: "改一下", decision: "request_changes" }, { label: "不用", decision: "reject" }, { label: "稍后", decision: "snooze" }
];

/** Reuses desktop read authorities; only presentation and stable card identity live here. */
export function projectAppFeed(db: RunnerDatabase, now = new Date()): ProjectedFeed {
  const cards = new Map<string, AppCard>();
  const targets = new Map<string, CardTarget>();
  const originByWork = new Map<string, string>();
  for (const proposal of listActionProposals(db, { status: "approved" })) {
    const action = proposal.actions[0];
    if (proposal.actions.length === 1 && action.type === "issue.create" && typeof action.result?.id === "number") {
      originByWork.set(`xw:work:issues:${action.result.id}`, proposalCardId(db, proposal.id));
    }
  }
  const workCardId = (workId: string) => originByWork.get(workId) ?? `work:${workId}`;
  const add = (card: AppCard, target: CardTarget) => {
    const state = db.sqlite.query<{ snoozed_until: string; previous_body: string | null; revised_by_user: number; updated_at: string }, [string]>(
      "select * from app_card_state where id=?"
    ).get(card.id);
    if (state && state.snoozed_until > now.toISOString()) return;
    if (state?.revised_by_user && target.kind === "proposal") { card.revised_by_user = true; card.previous_body = state.previous_body ?? undefined; }
    if (state && state.updated_at > card.updated_at) card.updated_at = state.updated_at;
    cards.set(card.id, card); targets.set(card.id, target);
  };
  const seen = new Set<string>();
  for (const row of readInboxPersonalItems(db, now)) {
    const item = row.inbox;
    if (item?.kind === "engineering") {
      const issue = getIssue(db, Number(item.issue_id));
      if (!issue || !row.work_id) continue;
      add({ schema: "app.card.v1", id: workCardId(row.work_id), kind: "decide", tone: "wait", label: "要你定 · 开始任务",
        subject_ref: { type: "work", id: row.work_id }, headline: issue.title,
        body: str(item.plan), risk: "high", source: str(item.project_name),
        primary: { label: "开始", decision: "approve" }, secondary: secondary.filter(action => action.decision !== "request_changes"),
        evidence: [{ label: "原消息", text: str(item.quote) }, { label: "我的理由", text: str(item.reason) }].filter(evidence => evidence.text),
        updated_at: issue.updated_at
      }, { kind: "engineering", id: String(issue.id) });
      continue;
    }
    if (!item || !["reply_draft", "reminder", "triage_issue", "todo"].includes(str(item.kind))) continue;
    const proposalId = str(item.proposal_id);
    const proposal = proposalId ? getActionProposal(db, proposalId) : null;
    const decision = proposalId ? getInboxDecisionByProposal(db, proposalId) : null;
    const todoId = Number(item.attention_item_id);
    const todo = !proposal ? getAttentionInboxItem(db, todoId) : null;
    if (!proposal && !todo) continue;
    if (proposal) seen.add(proposal.id);
    const id = decision ? `inbox:${decision.id}` : proposal ? `proposal:${proposal.id}` : `todo:${todoId}`;
    const chat = object(item.chat);
    const reply = item.kind === "reply_draft";
    add({
      schema: "app.card.v1", id, kind: "decide", tone: "wait",
      label: `要你定 · ${{ reply_draft: "回复", reminder: "提醒", triage_issue: "任务", todo: "待办" }[str(item.kind)]}`,
      subject_ref: { type: decision ? "inbox_decision" : "action_proposal", id: String(decision?.id ?? proposal?.id ?? todoId) },
      headline: str(item.title) || str(item.summary) || "有一件事要你定",
      body: str(item.draft) || str(item.body) || str(item.summary) || undefined,
      source: str(chat.label) ? `${chat.label} · ${str(chat.source)}` : undefined,
      evidence: [
        ...(str(item.quote) ? [{ label: "原消息", text: str(item.quote) }] : []),
        ...(str(item.reason) ? [{ label: "我的理由", text: str(item.reason) }] : [])
      ],
      risk: reply || item.risk !== "low" ? "high" : "low",
      primary: { label: reply ? "发送" : todo ? "完成" : "同意", decision: "approve" },
      secondary: todo ? secondary.filter(action => action.decision !== "request_changes") : secondary,
      updated_at: proposal?.updated_at ?? todo!.updated_at
    }, { kind: proposal ? "proposal" : "todo", id: proposal?.id ?? String(todoId) });
  }
  for (const proposal of listActionProposals(db, { status: "proposed" })) {
    if (seen.has(proposal.id)) continue;
    add({ schema: "app.card.v1", id: proposalCardId(db, proposal.id), kind: "decide", tone: "wait", label: "要你定 · 计划",
      subject_ref: { type: "action_proposal", id: proposal.id }, headline: proposal.summary || "请确认计划",
      risk: proposal.actions.every(action => action.risk === "low") ? "low" : "high",
      primary: { label: "同意", decision: "approve" }, secondary: secondary.filter(action => action.decision !== "request_changes"),
      evidence: proposal.actions.map(action => ({ label: action.type, text: action.summary || action.rationale || action.type })),
      updated_at: proposal.updated_at
    }, { kind: "proposal", id: proposal.id });
  }
  for (const row of readInboxAttention(db, now)) {
    if (!row.attention || !row.attention_id) continue;
    const item = row.attention;
    const refs = Array.isArray(item.source_refs) ? item.source_refs.map(object) : [];
    // Proposal-backed Inbox items were projected above. Only Gate actions belong here.
    const action = refs.find(ref => ref.authority === "pi_actions");
    if (!action) continue;
    const details = object(item.details);
    const id = `action:${str(action.local_id)}`;
    add({ schema: "app.card.v1", id, kind: "decide", tone: "wait", label: "要你定 · 操作",
      subject_ref: { type: "action_proposal", id: str(action.local_id) }, headline: str(details.title) || str(item.summary),
      body: str(item.summary), risk: "high", primary: { label: "同意", decision: "approve" }, secondary,
      updated_at: str(item.updated_at)
    }, { kind: "attention", id: row.attention_id });
  }
  const readers = commandCenterSectionReaders(db);
  const input = { limit: 100, now };
  for (const raw of readers.active_work(input).items ?? []) {
    const item = object(raw), run = object(item.latest_run);
    if (!["running", "recovering"].includes(str(run.status)) && item.status !== "todo") continue;
    const id = workCardId(str(item.id));
    add({ schema: "app.card.v1", id, kind: "running", tone: "run", label: "在跑",
      subject_ref: { type: "work", id: str(item.id) }, headline: str(item.title), risk: "low", secondary: [],
      progress: { stage: item.status === "todo" ? "已排队，等待执行" : str(run.phase) || "正在执行" },
      run_ref: str(run.id) ? { run_id: str(run.id), agent: str(run.provider) || "agent" } : undefined, updated_at: str(run.updated_at) || str(item.updated_at)
    }, { kind: "work", id: str(item.id) });
  }
  for (const raw of readers.recent_deliveries(input).items ?? []) {
    const item = object(raw), issue = object(item.issue);
    const id = workCardId(str(item.work_id));
    if (cards.has(id)) continue;
    add({ schema: "app.card.v1", id, kind: "delivered", tone: "done", label: "已交付",
      subject_ref: { type: "handoff", id: str(item.id) }, headline: str(issue.title) || str(item.summary) || "任务已交付",
      body: str(item.summary), risk: "low", secondary: [], updated_at: str(item.updated_at)
    }, { kind: "handoff", id: str(item.id) });
  }
  for (const row of commandCenterInboxReaders(db, () => []).human_review()) {
    const review = row.request;
    if (!review || !row.work_id) continue;
    add({ schema: "app.card.v1", id: workCardId(row.work_id), kind: "decide", tone: "wait", label: "要你定 · 验收",
      subject_ref: { type: "work", id: row.work_id }, headline: review.question,
      body: review.recommendation || undefined, risk: "high", review_kind: review.kind,
      primary: { label: "接受", decision: "approve" },
      secondary: [
        ...(review.kind !== "risk_acceptance" ? [{ label: "改一下", decision: "request_changes" as const }] : []),
        ...(review.kind !== "acceptance" ? [{ label: "拒绝", decision: "reject" as const }] : [])
      ],
      evidence: review.acceptance_summary.map(text => ({ label: "验收结果", text })), updated_at: review.created_at,
      run_ref: review.origin_run_id ? { run_id: review.origin_run_id, agent: "agent" } : undefined
    }, { kind: "review", id: review.id, issueId: review.issue_id, revision: review.revision, reviewKind: review.kind });
  }
  const items: AppFeedItem[] = [...cards.values()].map(card => ({ type: "card", id: card.id, at: card.updated_at, card }));
  for (const brief of listBriefs(db, 20)) {
    if (brief.body) items.push({ type: "message", id: `brief:${brief.id}`, role: "xuanwu", text: brief.body, at: brief.created_at });
  }
  for (const message of db.sqlite.query<{ id: string; role: "user" | "xuanwu"; text: string; created_at: string }, []>(
    "select * from app_messages order by created_at desc limit 100"
  ).all()) items.push({ type: "message", id: message.id, role: message.role, text: message.text, at: message.created_at });
  items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));
  return { page: { contract: "app.v1", items, status: {
    waiting: [...cards.values()].filter(card => card.kind === "decide").length,
    running: [...cards.values()].filter(card => card.kind === "running").length,
    state_text: "已连接"
  } }, targets };
}
