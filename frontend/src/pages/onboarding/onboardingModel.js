import { tx } from '../../i18n/tx.js';
// 上手对话的纯逻辑：步骤文案、汇总卡的取舍、汇报句子。组件只负责渲染与调用接口。

export const ONBOARDING_STEPS = [
  { id: 'tools', label: tx('onboarding.tools.label') },
  { id: 'know', label: tx('s.onboarding.onboardingModel.1') },
  { id: 'messages', label: tx('s.onboarding.onboardingModel.2') },
  { id: 'contact', label: tx('s.onboarding.onboardingModel.3') },
  { id: 'boundaries', label: tx('s.onboarding.onboardingModel.4') },
  { id: 'report', label: tx('s.onboarding.onboardingModel.5') },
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
  if (counts?.codex) parts.push(tx('s.onboarding.onboardingModel.6', { codex: counts.codex }));
  if (counts?.claude_code) parts.push(tx('s.onboarding.onboardingModel.7', { claude_code: counts.claude_code }));
  return parts.length ? tx('s.onboarding.onboardingModel.9', { value: parts.join(tx('s.onboarding.onboardingModel.8')) }) : tx('s.onboarding.onboardingModel.10');
}

export function profilesLine(profiles) {
  if (!profiles || profiles.total === 0) return '';
  if (profiles.running) return tx('s.onboarding.onboardingModel.11', { done: profiles.done, total: profiles.total });
  return profiles.failed ? tx('s.onboarding.onboardingModel.12', { value: profiles.done - profiles.failed, failed: profiles.failed }) : tx('s.onboarding.onboardingModel.13', { total: profiles.total });
}

const CONCLUSION_LABELS = { ignore: tx('s.onboarding.onboardingModel.14'), reply_draft: tx('s.onboarding.onboardingModel.15'), todo: tx('s.onboarding.onboardingModel.16'), reminder: tx('s.onboarding.onboardingModel.17'), triage_issue: tx('s.onboarding.onboardingModel.18'), remember: tx('s.onboarding.onboardingModel.19') };

export function reportSentence(report) {
  if (!report) return '';
  if (report.new_messages === 0) return tx('s.onboarding.onboardingModel.20');
  const handled = Object.entries(report.conclusions || {})
    .filter(([key, count]) => count > 0 && CONCLUSION_LABELS[key])
    .map(([key, count]) => tx('s.onboarding.onboardingModel.21', { value: CONCLUSION_LABELS[key], count }));
  const head = tx('s.onboarding.onboardingModel.22', { new_messages: report.new_messages, chats: report.chats });
  const need = report.needs_you_total > 0 ? tx('s.onboarding.onboardingModel.23', { needs_you_total: report.needs_you_total }) : tx('s.onboarding.onboardingModel.24');
  return `${head}${need}${handled.length ? tx('s.onboarding.onboardingModel.26', { value: handled.join(tx('s.onboarding.onboardingModel.25')) }) : ''}`;
}

export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

const WEEKDAYS = [tx('s.onboarding.onboardingModel.27'), tx('s.onboarding.onboardingModel.28'), tx('s.onboarding.onboardingModel.29'), tx('s.onboarding.onboardingModel.30'), tx('s.onboarding.onboardingModel.31'), tx('s.onboarding.onboardingModel.32'), tx('s.onboarding.onboardingModel.33')];

export function scheduleLine(schedule) {
  if (!schedule) return '';
  const days = [...(schedule.workdays || [])].sort((a, b) => a - b);
  const range = days.join(',') === '1,2,3,4,5' ? tx('s.onboarding.onboardingModel.34') : days.map(day => WEEKDAYS[day]).join(tx('s.onboarding.onboardingModel.25'));
  const brief = schedule.morning_brief ? tx('s.onboarding.onboardingModel.35', { morning_brief: schedule.morning_brief }) : '';
  return tx('s.onboarding.onboardingModel.36', { range, work_start: schedule.work_start, work_end: schedule.work_end, brief });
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
