// 使用编辑器的光标上下文，查询范围与选中建议时删除的 @ 范围保持一致。
export function projectReferenceContext(context) {
  if (context?.trigger !== '@') return null;
  const query = String(context.query || '').trim();
  const alias = /^(file|folder)(?:\s+(.*))?$/i.exec(query);
  if (alias) return { type: alias[1].toLowerCase(), query: alias[2] || '' };
  if (/^(project|issue|skill|plugin)(?:\s|$)/i.test(query)) return null;
  return { type: 'file', query };
}
