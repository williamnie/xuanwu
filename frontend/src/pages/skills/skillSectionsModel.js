// TD-8 B3 / TD-5 第 7 节：技能库分"知识型""可执行"两个区块；知识型可从本机 agent 目录导入。
// 后端字段：技能库条目的 `skill_kind = knowledge | executable`（由是否有有效 runtime manifest 推导）。

export const SKILL_SECTIONS = [
  { kind: 'knowledge', index: '01', title: '知识型', label: 'KNOWLEDGE', hint: '只是一份说明书：Pi 只能读技能目录里的文字文件，不运行脚本。' },
  { kind: 'executable', index: '02', title: '可执行', label: 'EXECUTABLE', hint: '带 runtime manifest，按 ADR-0058 的 handler 与 capability 门禁运行。' },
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

export const AGENT_LABELS = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', 'project-claude': '项目 · Claude Code' };

const STATUS = {
  new: { text: '未导入', tone: 'muted' },
  imported: { text: '已导入', tone: 'success' },
  update_available: { text: '有更新', tone: 'warning' },
};
export function candidateStatus(candidate) {
  return STATUS[candidate?.status] || STATUS.new;
}

/** 秘密拦截 > 其他问题 > 已导入：决定按钮是否可点及不可点时的说明。 */
export function candidateBlocker(candidate) {
  if (candidate.blocked?.length) return '有文件疑似含秘密，已拦下；改掉源文件后重新扫描。';
  if (candidate.problems?.length) return candidate.problems.join('；');
  if (candidate.status === 'imported') return '已是最新，无需再导入。';
  if (candidate.importable === false) return '暂不能导入。';
  return '';
}

export function candidateActionLabel(candidate) {
  return candidate.status === 'update_available' ? '导入更新' : '导入';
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

const OPERATION_TEXT = { installed: '已导入', updated: '已更新', unchanged: '内容没有变化' };
export function importResultText(result) {
  const parts = [`${result?.skill?.id || '技能'} ${OPERATION_TEXT[result?.operation] || '已导入'}`];
  if (result?.copied_files) parts.push(`复制 ${result.copied_files.length} 个文件`);
  if (result?.dropped?.length) parts.push(`丢弃 ${result.dropped.length} 个`);
  return parts.join(' · ');
}
