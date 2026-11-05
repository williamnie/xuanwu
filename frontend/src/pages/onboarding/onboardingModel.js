// 上手对话的纯逻辑：步骤文案、汇总卡的取舍、汇报句子。组件只负责渲染与调用接口。

export const ONBOARDING_STEPS = [
  { id: 'know', label: '认识你和你的项目' },
  { id: 'messages', label: '接上你的消息' },
  { id: 'contact', label: '有事怎么找你' },
  { id: 'boundaries', label: '我会怎么做事' },
  { id: 'report', label: '第一次汇报' },
];

export const DEFAULT_FOLDER = '~/Documents';

export function stepLabel(id) {
  return ONBOARDING_STEPS.find(step => step.id === id)?.label || id;
}

export function stepStatus(view, id) {
  return view?.steps?.[id]?.status || 'pending';
}

export function doneCount(view) {
  return ONBOARDING_STEPS.filter(step => stepStatus(view, step.id) !== 'pending').length;
}

/** 首页要不要自动打开上手：没完成、没点过"稍后"。 */
export function shouldAutoOpen(view) {
  return view?.phase === 'new' || view?.phase === 'active';
}

/** 首页提示条：开始过但没做完（包括点过"稍后"）。 */
export function resumeHint(view) {
  if (!view || view.phase === 'done' || view.phase === 'new') return null;
  const left = ONBOARDING_STEPS.length - doneCount(view);
  return left > 0 ? { left, step: view.current_step } : null;
}

/** 汇总卡：用户可以去掉不对的行；新项目默认不勾，点"也管起来"才加。 */
export function cardSelection(card) {
  return {
    about: [...(card?.about || [])],
    habits: [...(card?.habits || [])],
  };
}

export function newProjects(card) {
  return (card?.projects || []).filter(project => !project.project_id && project.path);
}

export function removeLine(selection, group, line) {
  return { ...selection, [group]: selection[group].filter(item => item !== line) };
}

export function sourceLabel(counts) {
  const parts = [];
  if (counts?.codex) parts.push(`Codex 的 ${counts.codex} 条`);
  if (counts?.claude_code) parts.push(`Claude Code 的 ${counts.claude_code} 条`);
  return parts.length ? `读了 ${parts.join('和 ')}记忆` : '没找到 Codex / Claude Code 的记忆';
}

export function profilesLine(profiles) {
  if (!profiles || profiles.total === 0) return '';
  if (profiles.running) return `正在给每个项目写名片（${profiles.done} / ${profiles.total}）`;
  return profiles.failed ? `名片写好了 ${profiles.done - profiles.failed} 个，${profiles.failed} 个没写成` : `${profiles.total} 个项目的名片写好了`;
}

const CONCLUSION_LABELS = { ignore: '不用管', reply_draft: '拟了回复', todo: '记成待办', reminder: '设了提醒', triage_issue: '建了任务', remember: '记住了' };

export function reportSentence(report) {
  if (!report) return '';
  if (report.new_messages === 0) return '过去 24 小时还没有消息进来。接上消息以后，我会在待我处理里给你汇报。';
  const handled = Object.entries(report.conclusions || {})
    .filter(([key, count]) => count > 0 && CONCLUSION_LABELS[key])
    .map(([key, count]) => `${CONCLUSION_LABELS[key]} ${count} 件`);
  const head = `过去 24 小时收到 ${report.new_messages} 条消息，来自 ${report.chats} 段对话。`;
  const need = report.needs_you_total > 0 ? `有 ${report.needs_you_total} 件需要你。` : '眼下没有需要你决定的事。';
  return `${head}${need}${handled.length ? `其余的我处理了：${handled.join('、')}。` : ''}`;
}

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function scheduleLine(schedule) {
  if (!schedule) return '';
  const days = [...(schedule.workdays || [])].sort((a, b) => a - b);
  const range = days.join(',') === '1,2,3,4,5' ? '周一到周五' : days.map(day => WEEKDAYS[day]).join('、');
  const brief = schedule.morning_brief ? `，早上 ${schedule.morning_brief} 发一份简报` : '';
  return `${range} ${schedule.work_start}–${schedule.work_end} 上班。下班后不打扰${brief}。`;
}

/** 钉钉 / 飞书这类消息来源插件在上手里的状态。 */
export function pluginStage(plugin, checks) {
  if (!plugin?.installed) return 'install';
  if (checks?.auth?.status === 'unauthorized') return 'login';
  if (!plugin.enabled) return 'enable';
  if (plugin.health?.reason === 'self_id_missing') return 'self';
  return 'ready';
}

export function selfSetting(plugin) {
  return (plugin?.settings || []).find(setting => setting.role === 'self_id') || null;
}
