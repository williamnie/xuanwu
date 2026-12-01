import { tx } from '../../i18n/tx.js';
// 「圈子」页（docs/design/personal-agent-experience.md 5.3）：Pi 认识的项目和人。
// 原助理页的底层数据（原始记忆、导入、排查、Soul、放权）在 设置（settingsNavigation.js 的 settingsRouteForAssistant）。
export const ASSISTANT_SECTIONS = Object.freeze([
  { id: 'projects' },
  { id: 'people' },
]);

const COPY = {
  'zh-CN': {
    people: { title: tx('s.assistant.assistantNavigation.1'), hint: tx('s.assistant.assistantNavigation.2'), description: tx('s.assistant.assistantNavigation.3') },
    projects: { title: tx('s.assistant.assistantNavigation.4'), hint: tx('s.assistant.assistantNavigation.5'), description: tx('s.assistant.assistantNavigation.6') },
  },
  'en-US': {
    people: { title: 'People', hint: 'People Xuanwu met through messages', description: 'People Xuanwu remembers from your messages: what they do, which projects they are in, and the rules you set. Mark Xuanwu\'s guesses right or wrong.' },
    projects: { title: 'Projects', hint: 'Written by Xuanwu, confirmed by you', description: 'Xuanwu writes a short intro for each project: what it is, what people call it, environments and deploys, people. Triage uses it to tell which project a message is about; once you confirm or edit something, Xuanwu only suggests changes.' },
  },
};

export function assistantSectionCopy(id, language = 'zh-CN') {
  const copy = COPY[language] || COPY['zh-CN'];
  return copy[id] || copy.projects;
}

const IDS = new Set(ASSISTANT_SECTIONS.map(section => section.id));

export function resolveAssistantSection(value) {
  const id = String(value || '').trim();
  return IDS.has(id) ? id : 'projects';
}
