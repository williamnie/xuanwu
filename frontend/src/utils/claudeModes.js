import { tx } from '../i18n/tx.js';
// Claude 运行方式：切换立即在进程内生效；herdr 服务由玄武在执行节点后台自动启动。
export const CLAUDE_MODE_CHOICES = Object.freeze([
  { id: 'sdk', label: 'Claude Agent SDK', description: tx('s.utils.claudeModes.1') },
  { id: 'herdr', label: tx('s.utils.claudeModes.2'), description: tx('s.utils.claudeModes.3') },
  { id: 'cli-fallback', label: 'Claude CLI', description: tx('s.utils.claudeModes.4') },
]);

export function claudeModeChoices(currentMode) {
  const active = CLAUDE_MODE_CHOICES.some(choice => choice.id === currentMode) ? currentMode : 'sdk';
  return CLAUDE_MODE_CHOICES.map(choice => ({ ...choice, active: choice.id === active }));
}

export function assertClaudeMode(mode) {
  if (!CLAUDE_MODE_CHOICES.some(choice => choice.id === mode)) throw new TypeError('Claude mode must be sdk, herdr or cli-fallback');
  return mode;
}
