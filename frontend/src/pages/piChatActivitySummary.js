/** 执行摘要那一行说什么：正在做的事优先，其次是已用了几个工具。 */
export function activitySummary({ list, running, t, text }) {
  const count = list.length;
  if (running) {
    const current = [...list].reverse().find((tool) => tool.state === 'running');
    if (current) {
      const calling = t('chat.activity.calling', { name: current.label ? `${current.name} · ${current.label}` : current.name });
      return count > 1 ? `${calling} · ${t('chat.activity.progress', { count })}` : calling;
    }
    const base = String(text || '').trim() ? t('chat.activity.replying') : t('chat.activity.thinking');
    return count > 0 ? `${base} · ${t('chat.activity.progress', { count })}` : base;
  }
  const errors = list.filter((tool) => tool.state === 'error').length;
  return errors > 0 ? t('chat.activity.usedWithErrors', { count, errors }) : t('chat.activity.used', { count });
}
