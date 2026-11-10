// 「圈子」页（docs/design/personal-agent-experience.md 5.3）：Pi 认识的项目和人。
// 原助理页的底层数据（原始记忆、导入、排查、Soul、放权）在 设置（settingsNavigation.js 的 settingsRouteForAssistant）。
export const ASSISTANT_SECTIONS = Object.freeze([
  { id: 'projects' },
  { id: 'people' },
]);

const COPY = {
  'zh-CN': {
    people: { title: '人', hint: '玄武从消息里认识的人', description: '同事发来消息后玄武记住的人：他做什么、在哪些项目里、你给他定的规则。玄武猜的那条点"对"或"不对"。' },
    projects: { title: '项目', hint: '玄武写的介绍，你点头或改一句', description: '玄武给每个项目写一段介绍：是什么、大家怎么称呼、环境与部署、相关的人。分拣靠它认出同事说的是哪个项目；你确认或改过的地方，玄武之后只提建议。' },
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
