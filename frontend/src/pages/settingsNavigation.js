import { tx } from '../i18n/tx.js';
// 设置 7 个分区（方案 6.3 + TD-5 1.2）：你与 Pi / 手机 App / 项目 / AI 连接 / 来源插件 / 通知与外部连接 / 高级。
// 手机 App 配对是常用入口，单独成区，不藏在高级里。
// “高级”是一个页面，内部按节折叠；节通过 advanced:<id> 深链展开。
// personal-agent-experience 第 3 节：全局 Soul 在「你与 Pi」（preferences）；原始记忆、导入、分拣排查、放权规则在 高级。
// 主导航「圈子」只放 Pi 认识的项目和人；它旧的"更多"深链由路由层转到这里（settingsRouteForAssistant）。
export const SETTINGS_SECTIONS = Object.freeze([
  { id: 'preferences' },
  { id: 'mobile' },
  { id: 'general' },
  { id: 'ai' },
  { id: 'plugins' },
  { id: 'notifications' },
  { id: 'advanced' },
]);

export const SETTINGS_ADVANCED_SECTIONS = Object.freeze([
  { id: 'diagnostics' },
  { id: 'security' },
  { id: 'skills' },
  { id: 'presets' },
  { id: 'activity' },
  { id: 'memory' },
  { id: 'memory-import' },
  { id: 'triage' },
  { id: 'autonomy' },
]);

// 旧 section 值（裸值与 advanced: 前缀两种写法）统一映射到新位置（方案 6.6）。
const LEGACY_SECTION_ROUTES = Object.freeze({
  supervisor: { tab: 'ai', section: '' },
  'code-agents': { tab: 'ai', section: '' },
  integrations: { tab: 'notifications', section: '' },
  'source-plugins': { tab: 'plugins', section: '' },
  permissions: { tab: 'advanced', section: 'security' },
  policies: { tab: 'advanced', section: 'security' },
  diagnostics: { tab: 'advanced', section: 'diagnostics' },
  skills: { tab: 'advanced', section: 'skills' },
  presets: { tab: 'advanced', section: 'presets' },
  activity: { tab: 'advanced', section: 'activity' },
  memory: { tab: 'advanced', section: 'memory' },
  'memory-import': { tab: 'advanced', section: 'memory-import' },
  autonomy: { tab: 'advanced', section: 'autonomy' },
  triage: { tab: 'advanced', section: 'triage' },
  'triage-debug': { tab: 'advanced', section: 'triage' },
  soul: { tab: 'preferences', section: '' },
  'mobile-pairing': { tab: 'mobile', section: '' },
  pairing: { tab: 'mobile', section: '' },
});

const SECTION_COPY = {
  'zh-CN': {
    mobile: { title: tx('s.settingsNavigation.1'), hint: tx('s.settingsNavigation.2'), description: tx('s.settingsNavigation.3') },
    general: { title: tx('s.settingsNavigation.4'), hint: tx('s.settingsNavigation.5'), description: tx('s.settingsNavigation.6') },
    ai: { title: tx('s.settingsNavigation.7'), hint: tx('s.settingsNavigation.8'), description: tx('s.settingsNavigation.9') },
    plugins: { title: tx('s.settingsNavigation.10'), hint: tx('s.settingsNavigation.11'), description: tx('s.settingsNavigation.12') },
    notifications: { title: tx('s.settingsNavigation.13'), hint: tx('s.settingsNavigation.14'), description: tx('s.settingsNavigation.15') },
    preferences: { title: tx('s.settingsNavigation.16'), hint: tx('s.settingsNavigation.17'), description: tx('s.settingsNavigation.18') },
    advanced: { title: tx('s.settingsNavigation.19'), hint: tx('s.settingsNavigation.20'), description: tx('s.settingsNavigation.21') },
  },
  'en-US': {
    mobile: { title: 'Mobile app', hint: 'Pair and manage phones', description: 'Generate a pairing code here and scan it with the Xuanwu mobile app. Each phone gets its own token and can be disconnected at any time.' },
    general: { title: 'Projects', hint: 'Repositories Xuanwu works on', description: 'Manage the projects Xuanwu works on and the default coding tool and permissions for each.' },
    ai: { title: 'AI connections', hint: 'Coding tools and the assistant', description: 'Coding tools write code; the Xuanwu assistant understands tasks, verifies results and talks with you. Without the assistant, tasks still run but cannot be verified automatically.' },
    plugins: { title: 'Source plugins', hint: 'What reaches Messages', description: 'Enable, sign in to and configure source plugins such as DingTalk or Feishu, and manage chat tiers and autonomy rules per source. Local plugins are unreviewed; only enable ones you trust.' },
    notifications: { title: 'Notifications & connections', hint: 'When to notify, which platforms', description: 'Choose how you are notified and connect GitHub, Feishu or Telegram to receive tasks or send notifications.' },
    preferences: { title: 'You & Xuanwu', hint: 'Soul, language, time zone, theme', description: 'Soul is global: Xuanwu reads it in chats, triage and replies. Below are interface language, time zone, theme and version. You can also just tell Xuanwu in a chat.' },
    advanced: { title: 'Advanced', hint: 'Review, raw memory, autonomy, upkeep', description: 'Everyday use rarely requires changes here. Expand only what you need.' },
  },
};

const ADVANCED_SECTION_COPY = {
  'zh-CN': {
    diagnostics: { title: tx('s.settingsNavigation.22'), hint: tx('s.settingsNavigation.23') },
    security: { title: tx('s.settingsNavigation.24'), hint: tx('s.settingsNavigation.25') },
    skills: { title: tx('s.settingsNavigation.26'), hint: tx('s.settingsNavigation.27') },
    presets: { title: tx('s.settingsNavigation.28'), hint: tx('s.settingsNavigation.29') },
    activity: { title: tx('s.settingsNavigation.30'), hint: tx('s.settingsNavigation.31') },
    memory: { title: tx('s.settingsNavigation.32'), hint: tx('s.settingsNavigation.33') },
    'memory-import': { title: tx('s.settingsNavigation.34'), hint: tx('s.settingsNavigation.35') },
    triage: { title: tx('s.settingsNavigation.36'), hint: tx('s.settingsNavigation.37') },
    autonomy: { title: tx('s.settingsNavigation.38'), hint: tx('s.settingsNavigation.39') },
  },
  'en-US': {
    diagnostics: { title: 'Maintenance', hint: 'Service health, diagnostics, concurrency, restart' },
    security: { title: 'Security & permissions', hint: 'Connection capabilities, approvals and source policies' },
    skills: { title: 'Skills & tools', hint: 'Skill library, MCP servers and skill runs' },
    presets: { title: 'Execution presets', hint: 'Reusable execution preferences and project defaults' },
    activity: { title: 'Processing history', hint: 'How a message became a task or action' },
    memory: { title: 'Raw memory', hint: 'Every remembered item, for review' },
    'memory-import': { title: 'Import memory', hint: 'Screen Codex / Claude Code memories' },
    triage: { title: 'Triage review', hint: 'What each triage saw and decided' },
    autonomy: { title: 'Autonomy rules', hint: 'What may run without asking' },
  },
};

export function settingsSectionCopy(tab, language = 'zh-CN') {
  const copy = SECTION_COPY[language] || SECTION_COPY['zh-CN'];
  return copy[tab] || copy.general;
}

export function advancedSectionCopy(section, language = 'zh-CN') {
  const copy = ADVANCED_SECTION_COPY[language] || ADVANCED_SECTION_COPY['zh-CN'];
  return copy[section] || copy.diagnostics;
}

const SECTION_IDS = new Set(SETTINGS_SECTIONS.map(item => item.id));
const ADVANCED_SECTION_IDS = new Set(SETTINGS_ADVANCED_SECTIONS.map(item => item.id));

export function resolveSettingsRoute(value = 'preferences') {
  const route = String(value || '').trim();
  if (SECTION_IDS.has(route)) return { tab: route, section: '' };
  if (LEGACY_SECTION_ROUTES[route]) return { ...LEGACY_SECTION_ROUTES[route] };
  if (route.startsWith('advanced:')) {
    const section = route.slice('advanced:'.length);
    if (ADVANCED_SECTION_IDS.has(section)) return { tab: 'advanced', section };
    if (LEGACY_SECTION_ROUTES[section]?.tab === 'advanced') return { ...LEGACY_SECTION_ROUTES[section] };
  }
  return { tab: 'preferences', section: '' };
}

export function settingsRouteId(route) {
  if (route?.tab === 'advanced' && ADVANCED_SECTION_IDS.has(route.section)) return `advanced:${route.section}`;
  return SECTION_IDS.has(route?.tab) ? route.tab : 'preferences';
}

// 圈子页曾有的"更多"分区（原助理页）→ 设置里的位置。
const ASSISTANT_SECTION_SETTINGS = Object.freeze({
  memory: 'advanced:memory', import: 'advanced:memory-import', triage: 'advanced:triage', soul: 'preferences', autonomy: 'advanced:autonomy',
});

/** 圈子的旧分区若已挪到设置，返回设置的 section 值；否则返回空串。 */
export function settingsRouteForAssistant(section) {
  return ASSISTANT_SECTION_SETTINGS[String(section || '').trim()] || '';
}
