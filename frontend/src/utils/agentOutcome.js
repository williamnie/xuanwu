import { getAppLocale } from './appTime.js';

const LABELS = {
  'zh-CN': { completed: '执行完成', failed: '执行失败', needs_user: '需要你处理' },
  'en-US': { completed: 'Execution completed', failed: 'Execution failed', needs_user: 'Needs your input' },
};

// 只处理助手末行的执行回执，代码示例和事件原文仍可按原样查看。
export function displayAgentText(text, locale = getAppLocale()) {
  if (!text) return '';
  const marker = /(?:^|\r?\n) {0,3}RUNNER_OUTCOME:[ \t]*(completed|failed|needs_user)[ \t]*(?:\|[ \t]*([^\r\n]*))?[ \t]*(?:\r?\n[ \t]*)*$/.exec(text);
  if (!marker) return text;
  const body = text.slice(0, marker.index);
  let fence = '';
  for (const match of body.matchAll(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/gm)) {
    const [, delimiter, rest] = match;
    if (!fence && !(delimiter[0] === '`' && rest.includes('`'))) fence = delimiter;
    else if (fence && delimiter.startsWith(fence) && !rest.trim()) fence = '';
  }
  if (fence) return text;
  const english = locale === 'en-US';
  const label = LABELS[english ? 'en-US' : 'zh-CN'][marker[1]];
  const reason = marker[2]?.trim();
  const outcome = reason ? label + (english ? ': ' : '：') + reason : label;
  return body.trimEnd() ? body.trimEnd() + '\n\n' + outcome : outcome;
}
