import { tx } from '../../i18n/tx.js';
// TD-8 B3 / TD-5 第 7 节：技能库分"知识型""可执行"两个区块；知识型可从本机 agent 目录导入。
// 后端字段：技能库条目的 `skill_kind = knowledge | executable`（由是否有有效 runtime manifest 推导）。

export const SKILL_SECTIONS = [
  { kind: 'knowledge', index: '01', title: tx('s.skills.skillSectionsModel.1'), label: 'KNOWLEDGE', hint: tx('s.skills.skillSectionsModel.2') },
  { kind: 'executable', index: '02', title: tx('s.skills.skillSectionsModel.3'), label: 'EXECUTABLE', hint: tx('s.skills.skillSectionsModel.4') },
];

/** 没有 skill_kind 的旧数据按知识型处理（与后端"manifest 无效即知识型"的保守规则一致）。 */
export function skillKindOf(skill) {
  return skill?.skill_kind === 'executable' ? 'executable' : 'knowledge';
}

export function splitSkillsByKind(skills = []) {
  const groups = { knowledge: [], executable: [] };
  for (const skill of skills) groups[skillKindOf(skill)].push(skill);
  return groups;
}

export const AGENT_LABELS = {
  claude: 'Claude Code',
  codex: 'Codex',
  'codex-superpowers': 'Codex Superpowers',
  'codex-plugins': 'Codex Plugins',
  agents: 'Agents',
  pi: 'Pi',
  'project-claude': tx('s.skills.skillSectionsModel.5'),
  'project-pi': tx('s.skills.skillSectionsModel.20'),
};

export const IMPORT_CATEGORIES = [
  { key: 'dingtalk', index: '01', label: tx('s.skills.skillSectionsModel.cat.dingtalk') },
  { key: 'dev', index: '02', label: tx('s.skills.skillSectionsModel.cat.dev') },
  { key: 'docs', index: '03', label: tx('s.skills.skillSectionsModel.cat.docs') },
  { key: 'browser', index: '04', label: tx('s.skills.skillSectionsModel.cat.browser') },
  { key: 'ops', index: '05', label: tx('s.skills.skillSectionsModel.cat.ops') },
  { key: 'other', index: '06', label: tx('s.skills.skillSectionsModel.cat.other') },
];

export function groupCandidatesByCategory(candidates = []) {
  const buckets = new Map(IMPORT_CATEGORIES.map(item => [item.key, []]));
  for (const item of candidates) {
    const key = buckets.has(item.category) ? item.category : 'other';
    buckets.get(key).push(item);
  }
  return IMPORT_CATEGORIES
    .map(meta => ({ ...meta, items: buckets.get(meta.key) || [] }))
    .filter(group => group.items.length > 0);
}

export function candidateSummary(candidate) {
  return candidate?.summary || candidate?.description || '';
}

const STATUS = {
  new: { text: tx('s.skills.skillSectionsModel.6'), tone: 'muted' },
  imported: { text: tx('s.skills.skillSectionsModel.7'), tone: 'success' },
  update_available: { text: tx('s.skills.skillSectionsModel.8'), tone: 'warning' },
};
export function candidateStatus(candidate) {
  return STATUS[candidate?.status] || STATUS.new;
}

/** 秘密拦截 > 其他问题 > 已导入：决定按钮是否可点及不可点时的说明。 */
export function candidateBlocker(candidate) {
  if (candidate.blocked?.length) return tx('s.skills.skillSectionsModel.9');
  if (candidate.problems?.length) return candidate.problems.join(tx('s.skills.skillSectionsModel.10'));
  if (candidate.status === 'imported') return tx('s.skills.skillSectionsModel.11');
  if (candidate.importable === false) return tx('s.skills.skillSectionsModel.12');
  return '';
}

export function candidateActionLabel(candidate) {
  return candidate.status === 'update_available' ? tx('s.skills.skillSectionsModel.13') : tx('s.skills.skillSectionsModel.14');
}

export function candidateKey(candidate) {
  return `${candidate.agent}:${candidate.project_id || ''}:${candidate.name}`;
}

/** 只按"来源 + 目录名"导入；项目目录来源带 project_id。范围由后端按来源决定（默认整个实例）。 */
export function importRequest(candidate) {
  return { agent: candidate.agent, name: candidate.name, ...(candidate.project_id ? { project_id: candidate.project_id } : {}) };
}

export function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

const OPERATION_TEXT = { installed: tx('s.skills.skillSectionsModel.7'), updated: tx('s.skills.skillSectionsModel.15'), unchanged: tx('s.skills.skillSectionsModel.16') };
export function importResultText(result) {
  const parts = [`${result?.skill?.id || tx('s.skills.skillSectionsModel.17')} ${OPERATION_TEXT[result?.operation] || tx('s.skills.skillSectionsModel.7')}`];
  if (result?.copied_files) parts.push(tx('s.skills.skillSectionsModel.18', { copied_filesLength: result.copied_files.length }));
  if (result?.dropped?.length) parts.push(tx('s.skills.skillSectionsModel.19', { droppedLength: result.dropped.length }));
  return parts.join(' · ');
}
