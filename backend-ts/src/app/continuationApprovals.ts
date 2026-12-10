/**
 * 续聊进你自己会话后，agent（Claude / Codex / Pi / Antigravity）弹出的原生授权：每条一张加急卡。
 * agent 那头几分钟后会自动拒绝，所以卡上带 expires_at，App / 桌宠单独弹出、倒计时，不排在别的卡后面。
 * 选项就是 agent 自己给的：仅这次、本会话都允许、以后都允许某类命令；拒绝走 secondary。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { AppCard } from "./appContract.ts";
import { agentSessionLabel } from "./externalAgentSessions.ts";
import { pendingContinuationApproval, type ContinuationRow } from "./sessionContinuationStore.ts";
import type { ApprovalOption, ApprovalPrompt } from "../providers/core/approvalPrompt.ts";
import { bt } from "../i18n/text.ts";

export const SESSION_APPROVAL_INTENT = "session_approval";
const CARD_PREFIX = "approval:session:";

type Row = ContinuationRow & { agent: string };

export function continuationApprovalCards(db: RunnerDatabase, now = new Date()): Array<{ messageId: string; card: AppCard }> {
  const rows = db.sqlite.query<Row, []>(`select m.*, s.agent from external_agent_messages m join external_agent_sessions s on s.id=m.session_key
    where m.status='waiting_approval' and m.approval_json<>''`).all();
  return rows.flatMap((row) => {
    const approval = pendingContinuationApproval(row, now);
    return approval ? [{ messageId: row.id, card: approvalCard(db, row, approval) }] : [];
  });
}

/** 卡上的选项 id 就是 agent 的 option id；拒绝没有选项，用 reject 决定。 */
export function continuationApprovalOption(approval: ApprovalPrompt, decision: string, choiceId?: string): ApprovalOption | undefined {
  if (decision === "reject") return approval.options.find((option) => option.kind === "deny");
  if (decision !== "approve") return undefined;
  const id = choiceId || approval.options.find((option) => option.kind === "allow_once")?.id;
  return approval.options.find((option) => option.id === id && option.kind !== "deny");
}

function approvalCard(db: RunnerDatabase, row: Row, approval: ApprovalPrompt): AppCard {
  const session = agentSessionLabel(db, row.session_key);
  const agent = row.agent;
  const allows = approval.options.filter((option) => option.kind !== "deny");
  const command = /^(bash|command|exec|execute|shell|run_command)/i.test(approval.tool);
  const edit = /^(edit|write|multiedit|notebookedit|file_change|apply_patch|file)/i.test(approval.tool);
  return {
    schema: "app.card.v1",
    id: `${CARD_PREFIX}${row.id}:${approval.id}`.slice(0, 500),
    kind: "decide",
    tone: "problem",
    intent: SESSION_APPROVAL_INTENT,
    label: bt("b.app.continuationApprovals.label", { agent }),
    subject_ref: { type: "agent_session", id: row.session_key },
    headline: command ? bt("b.app.appRunAccess.1", { agent }) : edit ? bt("b.app.appRunAccess.2", { agent }) : bt("b.app.appRunAccess.3", { agent, tool: approval.tool || "tool" }),
    ...(session ? { source: session.line } : {}),
    ...(approval.detail ? { body: approval.detail } : {}),
    choices: allows.map((option) => ({
      id: option.id,
      label: optionLabel(option),
      ...(option.rule ? { detail: option.rule } : {}),
      risk: option.kind === "allow_once" ? "low" as const : "high" as const
    })),
    ...(allows.some((option) => option.kind === "allow_once") ? { default_choice: allows.find((option) => option.kind === "allow_once")!.id } : {}),
    risk: "high",
    primary: { label: bt("b.app.continuationApprovals.allow"), decision: "approve" },
    secondary: approval.options.some((option) => option.kind === "deny") ? [{ label: bt("b.app.appRunAccess.9"), decision: "reject" }] : [],
    ...(approval.expires_at ? { expires_at: approval.expires_at } : {}),
    updated_at: row.updated_at
  };
}

function optionLabel(option: ApprovalOption): string {
  if (option.kind === "allow_session") return bt("b.app.continuationApprovals.session");
  if (option.kind === "allow_always") return bt("b.app.continuationApprovals.always");
  return bt("b.app.appRunAccess.8");
}
