// 发给执行者的每条 Run 提示词末尾带本 Run 的标记，验收时据此把 Provider 会话里的轮次对回 Run。
// Claude 的 provider_turn_id（SDK 结果消息 uuid、herdr 随机 id）不出现在 transcript 里，无法按 id 对齐。
const PREFIX = "Xuanwu Run ID: ";
const MARKER = /^Xuanwu Run ID: (\S+)$/gm;

export function appendRunPromptMarker(prompt: string, runID: string): string {
  if (!runID) return prompt;
  const marker = `${PREFIX}${runID}`;
  return prompt.trimEnd().endsWith(marker) ? prompt : `${prompt.trimEnd()}\n\n${marker}`;
}

/** 文本中最后一个 Run 标记；回退新会话的提示词会内嵌旧提示词，以最后一个为准。 */
export function promptRunID(text: string): string {
  let found = "";
  for (const match of text.matchAll(MARKER)) found = match[1]!;
  return found;
}
