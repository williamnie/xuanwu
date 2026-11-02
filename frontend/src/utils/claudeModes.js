// Claude 运行方式：切换立即在进程内生效；herdr 服务由玄武在执行节点后台自动启动。
export const CLAUDE_MODE_CHOICES = Object.freeze([
  { id: 'sdk', label: 'Claude Agent SDK', description: '默认方式，后台执行并支持运行中追加指令。' },
  { id: 'herdr', label: 'herdr 原生终端', description: '在 herdr 中运行交互式 Claude，复用本机订阅登录，可随时到终端接手。herdr 服务由玄武自动启动。' },
  { id: 'cli-fallback', label: 'Claude CLI', description: 'SDK 不可用时的命令行兼容方式。' },
]);

export const HERDR_ATTACH_COMMAND = 'herdr session attach xuanwu';

export function claudeModeChoices(currentMode) {
  const active = CLAUDE_MODE_CHOICES.some(choice => choice.id === currentMode) ? currentMode : 'sdk';
  return CLAUDE_MODE_CHOICES.map(choice => ({ ...choice, active: choice.id === active }));
}

export function assertClaudeMode(mode) {
  if (!CLAUDE_MODE_CHOICES.some(choice => choice.id === mode)) throw new TypeError('Claude mode must be sdk, herdr or cli-fallback');
  return mode;
}
