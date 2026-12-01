import { tx } from '../../i18n/tx.js';

// 导入候选的段落名由后端按中文存（数据，不随语言变）；显示时把已知段落名换成当前语言。
const SECTION_LABELS = () => ({
  '用户画像': tx('s.memory.memoryPageModel.section.profile'), '偏好': tx('s.memory.memoryPageModel.section.preferences'),
  '通用技巧': tx('s.memory.memoryPageModel.section.tips'), '知识': tx('s.memory.memoryPageModel.section.knowledge'),
  '教训': tx('s.memory.memoryPageModel.section.lessons'), '反馈': tx('s.memory.memoryPageModel.section.feedback'),
  '项目': tx('s.memory.memoryPageModel.section.project'), '参考': tx('s.memory.memoryPageModel.section.reference'),
  '笔记': tx('s.memory.memoryPageModel.section.notes'), '历史任务': tx('s.memory.memoryPageModel.section.history'),
});

export function memorySectionLabel(section) {
  const [head, ...rest] = String(section || '').split(' · ');
  return [SECTION_LABELS()[head] ?? head, ...rest].join(' · ');
}
