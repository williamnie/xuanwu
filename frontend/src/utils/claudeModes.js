// Claude 运行方式：设置页只保存，下次启动生效（不同模式是不同的 provider 实现）。
export const CLAUDE_MODE_CHOICES = Object.freeze([
  { id: 'sdk', label: 'Claude Agent SDK', description: '默认方式，后台执行并支持运行中追加指令。' },
  { id: 'herdr', label: 'herdr 原生终端', description: '在 herdr 中运行交互式 Claude，复用本机订阅登录，可随时到终端接手。需自行安装并启动 herdr。' },
  { id: 'cli-fallback', label: 'Claude CLI', description: 'SDK 不可用时的命令行兼容方式。' },
]);

export function claudeModeChoices(settings = {}) {
  const configured = settings?.claude_mode || 'sdk';
  const active = settings?.claude_mode_active || configured;
  return CLAUDE_MODE_CHOICES.map(choice => ({
    ...choice,
    selected: choice.id === configured,
    running: choice.id === active,
  }));
}

export function claudeModeNotice(settings = {}) {
  if (!settings?.claude_mode_restart_required) return '';
  const label = CLAUDE_MODE_CHOICES.find(choice => choice.id === settings.claude_mode)?.label || settings.claude_mode;
  return `已保存为「${label}」，重启玄武服务后生效；当前仍按原方式运行。`;
}

export function claudeModeUpdatePayload(mode) {
  if (!CLAUDE_MODE_CHOICES.some(choice => choice.id === mode)) throw new TypeError('Claude mode must be sdk, herdr or cli-fallback');
  return { claude_mode: mode };
}
