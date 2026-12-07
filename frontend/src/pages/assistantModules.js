import { PRODUCT_NAV_LABELS } from '../brand.js';
import { tx } from '../i18n/tx.js';

// 2026-12-07 Web 改版：一级只留 待我处理（首页）/ 对话 / 任务 / 消息；圈子、统计收进「更多」。
// 事项不再是一级入口（路由保留给卡片里的「来龙去脉」）；执行记录收进任务，作为任务的子视图。
export const PRODUCT_NAV_ITEMS = Object.freeze([
  {
    page: 'inbox',
    label: PRODUCT_NAV_LABELS.commandCenter,
    icon: 'command-center',
    placement: 'primary',
    availability: 'available',
  },
  {
    page: 'ask-xuanwu',
    label: PRODUCT_NAV_LABELS.askXuanwu,
    icon: 'ask-xuanwu',
    placement: 'primary',
    availability: 'available',
  },
  {
    page: 'tasks',
    label: PRODUCT_NAV_LABELS.work,
    icon: 'work',
    placement: 'primary',
    availability: 'available',
  },
  {
    page: 'messages',
    label: PRODUCT_NAV_LABELS.messages,
    icon: 'messages',
    placement: 'primary',
    availability: 'available',
  },
  {
    page: 'runs',
    label: PRODUCT_NAV_LABELS.runs,
    icon: 'runs',
    placement: 'subview',
    parent: 'tasks',
    availability: 'compatibility',
  },
  {
    page: 'automations',
    label: PRODUCT_NAV_LABELS.automations,
    icon: 'automations',
    placement: 'subview',
    parent: 'tasks',
    availability: 'compatibility',
  },
  {
    page: 'matters',
    label: PRODUCT_NAV_LABELS.matters,
    icon: 'matters',
    placement: 'subview',
    parent: 'inbox',
    availability: 'compatibility',
  },
  {
    page: 'assistant',
    label: PRODUCT_NAV_LABELS.assistant,
    icon: 'assistant',
    placement: 'secondary',
    availability: 'available',
  },
  {
    page: 'analytics',
    label: PRODUCT_NAV_LABELS.analytics,
    icon: 'analytics',
    placement: 'secondary',
    availability: 'available',
  },
  {
    page: 'settings',
    label: PRODUCT_NAV_LABELS.settings,
    icon: 'settings',
    placement: 'footer',
    availability: 'available',
  },
]);

export const PRODUCT_ROUTE_ALIASES = Object.freeze({
  'command-center': 'inbox',
  work: 'tasks',
});

export const PRODUCT_COMPAT_ROUTE_REDIRECTS = Object.freeze({
  ...PRODUCT_ROUTE_ALIASES,
  dashboard: 'inbox',
  'pi-chat': 'ask-xuanwu',
  issues: 'tasks',
  sessions: 'runs',
  cron: 'automations',
  'pi-automations': 'automations',
  'pi-approvals': 'inbox',
  'attention-inbox': 'inbox',
  'pi-inbox': 'inbox',
  'pi-memory': 'assistant',
  projects: 'settings',
});

export function resolveProductPage(page) {
  return PRODUCT_COMPAT_ROUTE_REDIRECTS[page] || page;
}

export function productNavPageForRoute(page) {
  const resolvedPage = PRODUCT_COMPAT_ROUTE_REDIRECTS[page] || page;
  if (isAssistantModulePage(resolvedPage)) return 'settings';
  // 子视图（如自动化）在侧栏中高亮所属的一级页面。
  return PRODUCT_NAV_ITEMS.find(item => item.page === resolvedPage && item.placement === 'subview')?.parent || resolvedPage;
}

export const PI_ASSISTANT_CONFIG_MODULES = [
  {
    page: 'pi-skills',
    tab: 'skills',
    label: 'Skills',
    title: 'Skills',
    description: tx('s.assistantModules.1')
  },
  {
    page: 'pi-activity',
    tab: 'activity',
    label: 'Activity',
    title: 'Activity',
    description: tx('s.assistantModules.2')
  },
  {
    page: 'pi-policies',
    tab: 'policies',
    label: 'Policies',
    title: 'Policies',
    description: tx('s.assistantModules.3')
  }
];

export const PI_ASSISTANT_MODULES = [
  ...PI_ASSISTANT_CONFIG_MODULES,
];

export function assistantModuleForPage(page) {
  return PI_ASSISTANT_MODULES.find((module) => module.page === page) || null;
}

export function isAssistantModulePage(page) {
  const module = assistantModuleForPage(page);
  return Boolean(module?.tab);
}
