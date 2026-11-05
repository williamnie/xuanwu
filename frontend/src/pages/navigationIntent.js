// 页面间一次性的跳转意图（例如记忆页的来源 → 消息页的某个会话、待我处理 → 记忆页的"待确认"）。
// 只在内存里存一次，目标页挂载时读取并清掉；不进 URL，也不持久化。
const intents = new Map();

export function setNavigationIntent(key, value) {
  intents.set(key, value);
}

export function peekNavigationIntent(key) {
  return intents.get(key);
}

export function clearNavigationIntent(key) {
  intents.delete(key);
}

export const MESSAGES_CHAT_INTENT = 'messages.chat';
export const MEMORY_FILTER_INTENT = 'memory.filter';
export const AUTOMATION_DRAFT_INTENT = 'automations.create';
