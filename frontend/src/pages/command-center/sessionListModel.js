// 首页「你的会话」（/api/agent-sessions）：你在电脑上开的 codex / claude 会话停下来问你，或玄武转进去的续聊，每个一行。
const TONES = { wait: 'warning', problem: 'error', run: 'running' };

export function sessionRows(result) {
  return (result?.sessions || []).map(card => ({
    key: card.id,
    id: card.subject_ref.id,
    title: card.headline,
    note: card.body || '',
    meta: [card.label, card.facts?.find(fact => fact.key === 'project')?.value].filter(Boolean).join(' · '),
    tone: TONES[card.tone] || 'idle',
    // 在跑的没有「先不看」。
    dismissible: (card.secondary || []).length > 0,
    updatedAt: card.updated_at,
  }));
}
