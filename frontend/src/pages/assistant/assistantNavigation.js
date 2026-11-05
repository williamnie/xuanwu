// 「助理」页：玄武作为个人助理的那部分——记住什么、从哪导入、分拣怎么判的、你是谁、哪些事可以自己做。
// 参照朱雀，每块一个独立分区，不再折叠在 设置 · 高级 里。
export const ASSISTANT_SECTIONS = Object.freeze([
  { id: 'memory' },
  { id: 'import' },
  { id: 'projects' },
  { id: 'triage' },
  { id: 'soul' },
  { id: 'autonomy' },
]);

const COPY = {
  'zh-CN': {
    memory: { title: '记忆', hint: '记住的人、项目与约定', description: '玄武记住的偏好、项目事实、人和约定。从消息里推断的要你确认后才算"我说的"；放权规则同步来的只能撤销。' },
    import: { title: '导入记忆', hint: '从 Codex / Claude Code 筛选', description: '把 Codex、Claude Code 干活时攒下的记忆筛进来，玄武就有了真实的项目背景。只读源文件，每条都过你的手。' },
    projects: { title: '项目名片', hint: 'Pi 起草、你来订正', description: '分拣靠名片认出同事说的是哪个项目：别名、域名、环境与部署、相关的人。Pi 从仓库、记忆和消息里起草并写明依据，你确认或改过的字段会锁定。' },
    triage: { title: '分拣排查', hint: '每次分拣看到了什么、判了什么', description: '逐次查看分拣用到的上下文、模型输出和最终结论；判断错了可以标注期望结论，作为以后评测的依据。' },
    soul: { title: 'Soul', hint: '你是谁、在意什么', description: '用你自己的话写给玄武：你是谁、在意什么、怎么做事。它影响玄武怎么理解和表达，改变不了工具、授权和完成标准。' },
    autonomy: { title: '放权规则', hint: '哪些事可以不问你', description: '来自消息的动作默认都问你；在这里看哪些已放开为自动、哪些禁止，随时收回。' },
  },
  'en-US': {
    memory: { title: 'Memory', hint: 'People, projects and commitments', description: 'Preferences, project facts, people and commitments Xuanwu remembers. Memories inferred from messages need your confirmation; ones synced from autonomy rules can only be revoked.' },
    import: { title: 'Import memory', hint: 'Screen Codex / Claude Code memories', description: 'Screen what Codex and Claude Code learned while working so Xuanwu has real project context. Source files are read-only and every item goes through you.' },
    projects: { title: 'Project profiles', hint: 'Drafted by Pi, corrected by you', description: 'Triage uses profiles to tell which project a message is about: aliases, domains, environments and deploys, people. Pi drafts from the repo, memories and messages with evidence; fields you confirm or edit are locked.' },
    triage: { title: 'Triage review', hint: 'What each triage saw and decided', description: 'Inspect the context, model output and final decisions of each triage run; mark wrong decisions with the expected one for later evaluation.' },
    soul: { title: 'Soul', hint: 'Who you are and what you care about', description: 'Tell Xuanwu in your own words who you are, what you care about and how you work. It shapes understanding and tone, never tools, permissions or completion criteria.' },
    autonomy: { title: 'Autonomy rules', hint: 'What may run without asking', description: 'Actions from messages ask you by default. See which are released to run automatically or forbidden, and take them back any time.' },
  },
};

export function assistantSectionCopy(id, language = 'zh-CN') {
  const copy = COPY[language] || COPY['zh-CN'];
  return copy[id] || copy.memory;
}

const IDS = new Set(ASSISTANT_SECTIONS.map(section => section.id));

export function resolveAssistantSection(value) {
  const id = String(value || '').trim();
  return IDS.has(id) ? id : 'memory';
}

// 旧的 设置 深链（记忆曾在 设置 · 高级 里）改落到助理页。
const LEGACY_SETTINGS_SECTIONS = Object.freeze({
  memory: 'memory',
  'advanced:memory': 'memory',
  soul: 'soul',
  autonomy: 'autonomy',
  'triage-debug': 'triage',
});

/** 设置的 section 值若已迁到助理页，返回对应分区；否则返回空串。 */
export function assistantSectionForSettings(section) {
  return LEGACY_SETTINGS_SECTIONS[String(section || '').trim()] || '';
}
