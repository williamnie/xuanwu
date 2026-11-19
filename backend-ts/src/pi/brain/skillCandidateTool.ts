/**
 * ADR-XW-0101 第 3 节「用户驱动」：用户在对话里说"把这件事总结成技能"时，玄武起草一张候选技能卡。
 *
 * 只出卡，不安装、不启用、不授权；留下 / 删除由用户在卡片上点，讨论修改用 proposal_revise。
 * 分拣与收件箱审议拿不到这个工具。
 */
import { Type } from "typebox";
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { RunnerDatabase } from "../../db/database.ts";
import { formatModelVisibleToolOutput } from "../../security/promptInjectionDefense.ts";
import { createSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { isTriageSource } from "../contact/notifyUserTool.ts";
import { recordBrainEvent } from "./brainLedger.ts";

export { PI_SKILL_CANDIDATE_TOOL_NAMES } from "./brainToolNames.ts";

const params = Type.Object({
  skill_id: Type.String({ minLength: 1, maxLength: 64, description: "技能名：小写字母、数字和连字符，与 SKILL.md 的 name 一致" }),
  skill_md: Type.String({ minLength: 1, maxLength: 64000, description: "完整的 SKILL.md：front matter 含 name、description（写清什么时候用），正文写步骤、判断要点和注意事项" }),
  actions_json: Type.Optional(Type.String({ maxLength: 64000, description: [
    "可选：行动清单 actions.json（xw.skill-actions.v1）。要让玄武以后按分拣自动出卡执行时才写。",
    "trigger.people 用 person_lookup / inbox_chat_read 查到的 {source, sender_key, label}，trigger.chats 用 {id: 收件箱会话 id, label}；至少写一个。",
    "params 每个都要 enum 或以 ^ 开头、$ 结尾的 pattern；commands 是 argv 模板（{参数} 占位，{skill_dir} 是技能目录），cwd 为绝对路径或 ~/ 开头；",
    "issues 是派给 coding agent 的任务（用户上线、改代码一般这样办）：{id, project: 写死的已登记项目 id, provider?: codex|claude, title, body, acceptance, start?: 默认 true}，",
    "模板只能用 {参数} 和 {output.<键>}，别把对方消息原文写进去；用户点执行卡才开工，放权自动时只出计划卡等用户点开始。",
    "replies 只能 to: requester，template 可用 {参数}、{output.<键>}（命令最后一行 JSON 输出）和 {issue.<id>}（建出的任务号）；limits 可写 on_duty_only、daily_cap。"
  ].join("") })),
  target_skill_key: Type.Optional(Type.String({ description: "修订已安装技能时填它的 key（skill_library_list 查）；新技能不填" })),
  change_summary: Type.Optional(Type.String({ maxLength: 1000, description: "修订时一句话说改了什么" })),
  evidence: Type.Optional(Type.Array(Type.Object({ label: Type.String({ maxLength: 60 }), text: Type.String({ maxLength: 600 }) }), {
    maxItems: 10, description: "依据：这次总结参考了哪几次处理（时间、谁、做了什么）"
  }))
}, { additionalProperties: false });

export function createSkillCandidateTools(db: RunnerDatabase, context: { source?: string; conversationID?: string } = {}): ToolDefinition[] {
  if (isTriageSource(context.source)) return [];
  const tool: ToolDefinition<typeof params> = {
    name: "skill_candidate_propose",
    label: "Skill Candidate Propose",
    description: "把用户反复处理的一类事情总结成候选技能，出一张卡等用户「留下」「删除」或继续讨论。只出卡，不安装、不授权；留下之后才生效。用户要改就用 proposal_revise 改这张卡。",
    parameters: params,
    async execute(_id, input) {
      let details: Record<string, unknown>;
      try {
        const target = typeof input.target_skill_key === "string" && input.target_skill_key.trim() ? input.target_skill_key.trim() : "";
        const { candidate, proposal } = createSkillCandidate(db, {
          skill_id: input.skill_id, skill_md: input.skill_md, actions_json: input.actions_json, change_summary: input.change_summary,
          origin: target ? "revision" : "user", kind: target ? "revision" : "new", target_skill_key: target,
          evidence: input.evidence, conversation_id: context.conversationID ?? ""
        });
        recordBrainEvent(db, {
          origin: "skill", kind: "skill_candidate_proposed", subjectRef: `proposal:${proposal.id}`,
          title: `候选技能：${candidate.skill_id}`, importance: "needs_owner", detail: { candidate_id: candidate.id, origin: candidate.origin }
        });
        details = { ok: true, proposal_id: proposal.id, candidate_id: candidate.id, message: `候选技能卡已生成（proposal:${proposal.id}）。等用户留下或删除；要改就用 proposal_revise。留下之前不会生效。` };
      } catch (error) {
        details = { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
      return { content: [{ type: "text", text: formatModelVisibleToolOutput(details) }], details } satisfies AgentToolResult<unknown>;
    }
  };
  return [tool as unknown as ToolDefinition];
}
