/**
 * ADR-XW-0101：候选技能卡与「按技能办」在手机信息流里的呈现。只做展示，不读写授权。
 *
 * - 候选技能：主操作「留下」（批准 = 安装并授权），次操作「改一下」（讨论修改）、「删除」（驳回）、「稍后」；
 * - 按技能办：正文是要执行的命令、要派的活（只是预览，执行时按已安装技能重新展开）。
 */
import type { ActionProposalRecord } from "../db/repositories/pi/actionProposals.ts";
import { parseSkillActions } from "../skills/business/skillActions.ts";
import { skillCandidateTitle } from "../skills/business/skillCandidates.ts";
import type { AppCard } from "./appContract.ts";
import { bt } from "../i18n/text.ts";

type Payload = Record<string, unknown>;

export function skillCandidateCard(proposal: ActionProposalRecord, id: string): AppCard {
  const payload = proposal.actions[0]?.payload ?? {};
  const revision = payload.kind === "revision";
  const evidence = Array.isArray(payload.evidence) ? (payload.evidence as Payload[]).slice(0, 6).map((item) => ({ label: String(item.label || bt("b.app.skillCards.1")), text: String(item.text || "—") })) : [];
  return {
    schema: "app.card.v1", id, kind: "decide", tone: "xuanwu", label: revision ? bt("b.app.skillCards.2") : bt("b.app.skillCards.3"),
    subject_ref: { type: "skill_candidate", id: proposal.id },
    // 标题只放一句短名（技能正文的一级标题），触发条件和 id 进正文，避免整段描述占满卡片。
    headline: bt("b.app.skillCards.6", { value: revision ? bt("b.app.skillCards.4") : bt("b.app.skillCards.5"), skillCandidateTitle: skillCandidateTitle(payload, proposal.summary) }),
    body: [String(payload.change_summary ?? "").trim(), triggerLine(payload), stripFrontMatter(String(payload.skill_md ?? ""))].filter(Boolean).join("\n\n").slice(0, 4000),
    // 不是等着你办的事：留下后玄武遇到同类请求照这个做，不留也没关系。
    facts: actionFacts(String(payload.actions_json ?? "")),
    evidence, risk: "high",
    primary: { label: bt("b.app.skillCards.7"), decision: "approve" },
    secondary: [{ label: bt("b.app.skillCards.8"), decision: "request_changes" }, { label: bt("b.app.skillCards.9"), decision: "reject" }, { label: bt("b.app.skillCards.10"), decision: "snooze" }],
    updated_at: proposal.updated_at
  };
}

/** 按技能办的卡片正文：要跑的命令和办完后的回复（回复只出草稿）。 */
export function skillRunBody(payload: Payload, error?: string): string {
  const commands = Array.isArray(payload.commands_preview) ? (payload.commands_preview as Payload[]).map((item) => bt("b.app.skillCards.11", { String: String(item.command ?? ""), String2: String(item.cwd ?? "") })) : [];
  const issues = Array.isArray(payload.issues_preview) ? (payload.issues_preview as Payload[]).map((item) =>
    bt("b.app.skillCards.14", { String: String(item.project ?? ""), String2: String(item.title ?? ""), value: item.start === false ? bt("b.app.skillCards.12") : bt("b.app.skillCards.13") })) : [];
  const replies = Array.isArray(payload.replies_preview) ? (payload.replies_preview as Payload[]).map((item) => bt("b.app.skillCards.15", { String: String(item.template ?? "") })) : [];
  return [...(error ? [bt("b.app.skillCards.16", { error })] : []), bt("b.app.skillCards.17", { String: String(payload.skill_id ?? "") }), ...commands, ...issues, ...replies].join("\n");
}

function actionFacts(text: string): AppCard["facts"] {
  if (!text.trim()) return [{ label: bt("b.app.skillCards.18"), value: bt("b.app.skillCards.19") }];
  try {
    const actions = parseSkillActions(text);
    const who = [...actions.trigger.people.map((person) => person.label || person.sender_key), ...actions.trigger.chats.map((chat) => chat.label || bt("b.app.skillCards.20", { id: chat.id }))].join(bt("b.app.skillCards.21"));
    return [
      { label: bt("b.app.skillCards.22"), value: actions.trigger.summary },
      ...(actions.trigger.matches ? [{ label: bt("b.app.skillCards.matches"), value: actions.trigger.matches }, { label: bt("b.app.skillCards.autoWhen"), value: actions.trigger.auto_when! }] : []),
      { label: bt("b.app.skillCards.23"), value: who || "—" },
      ...actions.commands.map((command) => ({ label: bt("b.app.skillCards.24", { id: command.id }), value: command.argv.join(" ") })),
      ...actions.issues.map((issue) => ({ label: bt("b.app.skillCards.25", { id: issue.id }), value: bt("b.app.skillCards.26", { project: issue.project, value: issue.provider ? ` · ${issue.provider}` : "", title: issue.title }) })),
      ...actions.replies.map((reply) => ({ label: bt("b.app.skillCards.27"), value: reply.template })),
      { label: bt("b.app.skillCards.28"), value: [actions.limits.on_duty_only ? bt("b.app.skillCards.29") : "", actions.limits.daily_cap ? bt("b.app.skillCards.30", { daily_cap: actions.limits.daily_cap }) : ""].filter(Boolean).join(bt("b.app.skillCards.31")) || bt("b.app.skillCards.32") }
    ];
  } catch (error) {
    return [{ label: bt("b.app.skillCards.33"), value: bt("b.app.skillCards.34", { value: error instanceof Error ? error.message : String(error) }) }];
  }
}

function triggerLine(payload: Payload): string {
  const description = String(payload.description ?? "").trim();
  const id = String(payload.skill_id ?? "").trim();
  return [description && bt("b.app.skillCards.35", { description }), id && `\`${id}\``].filter(Boolean).join("\n\n");
}

function stripFrontMatter(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}
