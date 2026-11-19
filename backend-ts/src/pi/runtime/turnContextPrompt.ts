/**
 * 对话系统提示词分成两块：固定规则，和每回合重新生成的「本回合上下文」（时间、现状摘要、IM 上下文、
 * 记忆、承诺、技能上下文）。
 *
 * Pi SDK 按 section 对比会话里已有的系统提示词，变了的 section 整段作为一条 system 消息追加进会话，
 * 之后每次请求都会发给模型。两块混在一起时，每回合都会把整份固定规则（约 1 万 token）再追加一遍，
 * 模型同时看到多份规则和多份互相矛盾的旧现状。分开后固定规则留在 preamble，只有本回合上下文随
 * addendum 更新。
 */
export const PI_TURN_CONTEXT_HEADER =
  "## Turn context (regenerated every turn; supersedes any earlier turn context)";

/** 按标记切开：标记之前是固定规则，标记起是本回合上下文。没有标记时整份都是固定规则。 */
export function splitTurnContextPrompt(systemPrompt: string): { stable: string; turn: string } {
  const marker = `\n${PI_TURN_CONTEXT_HEADER}`;
  const index = systemPrompt.indexOf(marker);
  if (index >= 0) return { stable: systemPrompt.slice(0, index), turn: systemPrompt.slice(index + 1) };
  if (systemPrompt.startsWith(PI_TURN_CONTEXT_HEADER)) return { stable: "", turn: systemPrompt };
  return { stable: systemPrompt, turn: "" };
}
