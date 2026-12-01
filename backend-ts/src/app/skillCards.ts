/**
 * ADR-XW-0101：候选技能卡与「按技能办」在手机信息流里的呈现。只做展示，不读写授权。
 *
 * - 候选技能：主操作「留下」（批准 = 安装并授权），次操作「改一下」（讨论修改）、「删除」（驳回）、「稍后」；
 * - 按技能办：正文是要执行的命令、要派的活（只是预览，执行时按已安装技能重新展开）。
 */
import type { ActionProposalRecord } from "../db/repositories/pi/actionProposals.ts";
import { parseSkillActions } from "../skills/business/skillActions.ts";
import type { AppCard } from "./appContract.ts";

type Payload = Record<string, unknown>;

export function skillCandidateCard(proposal: ActionProposalRecord, id: string): AppCard {
  const payload = proposal.actions[0]?.payload ?? {};
  const revision = payload.kind === "revision";
  const evidence = Array.isArray(payload.evidence) ? (payload.evidence as Payload[]).slice(0, 6).map((item) => ({ label: String(item.label || "依据"), text: String(item.text || "—") })) : [];
  return {
    schema: "app.card.v1", id, kind: "decide", tone: "xuanwu", label: revision ? "玄武想学 · 修订技能" : "玄武想学 · 新技能",
    subject_ref: { type: "skill_candidate", id: proposal.id },
    // 标题只放一句短名（技能正文的一级标题），触发条件和 id 进正文，避免整段描述占满卡片。
    headline: `${revision ? "想改" : "想学"}：${skillTitle(payload, proposal.summary)}`,
    body: [String(payload.change_summary ?? "").trim(), triggerLine(payload), stripFrontMatter(String(payload.skill_md ?? ""))].filter(Boolean).join("\n\n").slice(0, 4000),
    // 不是等着你办的事：留下后玄武遇到同类请求照这个做，不留也没关系。
    facts: actionFacts(String(payload.actions_json ?? "")),
    evidence, risk: "high",
    primary: { label: "留下", decision: "approve" },
    secondary: [{ label: "改一下", decision: "request_changes" }, { label: "删除", decision: "reject" }, { label: "稍后", decision: "snooze" }],
    updated_at: proposal.updated_at
  };
}

/** 按技能办的卡片正文：要跑的命令和办完后的回复（回复只出草稿）。 */
export function skillRunBody(payload: Payload, error?: string): string {
  const commands = Array.isArray(payload.commands_preview) ? (payload.commands_preview as Payload[]).map((item) => `$ ${String(item.command ?? "")}  （${String(item.cwd ?? "")}）`) : [];
  const issues = Array.isArray(payload.issues_preview) ? (payload.issues_preview as Payload[]).map((item) =>
    `派活（${String(item.project ?? "")}）：${String(item.title ?? "")}${item.start === false ? "（只建不开工）" : "（建好就开工）"}`) : [];
  const replies = Array.isArray(payload.replies_preview) ? (payload.replies_preview as Payload[]).map((item) => `回复草稿：${String(item.template ?? "")}`) : [];
  return [...(error ? [`上次执行失败：${error}`] : []), `技能：${String(payload.skill_id ?? "")}`, ...commands, ...issues, ...replies].join("\n");
}

function actionFacts(text: string): AppCard["facts"] {
  if (!text.trim()) return [{ label: "类型", value: "说明型技能（不自动执行）" }];
  try {
    const actions = parseSkillActions(text);
    const who = [...actions.trigger.people.map((person) => person.label || person.sender_key), ...actions.trigger.chats.map((chat) => chat.label || `会话 ${chat.id}`)].join("、");
    return [
      { label: "什么时候用", value: actions.trigger.summary },
      { label: "谁能触发", value: who || "—" },
      ...actions.commands.map((command) => ({ label: `命令 ${command.id}`, value: command.argv.join(" ") })),
      ...actions.issues.map((issue) => ({ label: `派活 ${issue.id}`, value: `${issue.project}${issue.provider ? ` · ${issue.provider}` : ""}：${issue.title}` })),
      ...actions.replies.map((reply) => ({ label: "回复草稿", value: reply.template })),
      { label: "限制", value: [actions.limits.on_duty_only ? "只在值守时间自动" : "", actions.limits.daily_cap ? `每天最多 ${actions.limits.daily_cap} 次` : ""].filter(Boolean).join("，") || "无" }
    ];
  } catch (error) {
    return [{ label: "行动清单", value: `不合规：${error instanceof Error ? error.message : String(error)}` }];
  }
}

function skillTitle(payload: Payload, summary: string): string {
  const heading = stripFrontMatter(String(payload.skill_md ?? "")).match(/^#{1,3}\s+(.+?)\s*$/m)?.[1]?.trim();
  const fallback = String(payload.skill_id ?? "") || String(payload.description ?? summary);
  const title = heading || fallback;
  return title.length > 40 ? `${title.slice(0, 39)}…` : title;
}

function triggerLine(payload: Payload): string {
  const description = String(payload.description ?? "").trim();
  const id = String(payload.skill_id ?? "").trim();
  return [description && `**什么时候用**：${description}`, id && `\`${id}\``].filter(Boolean).join("\n\n");
}

function stripFrontMatter(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}
