// 消息页上 Pi 的那部分（docs/design/personal-agent-experience.md 5.4）：结论做到了哪一步、Pi 认识的这个人。纯函数。

const ISSUE_STATUS = { triage: '等你说开始', todo: '排队中', in_progress: '进行中', needs_user: '等你', done: '已完成', failed: '失败了', cancelled: '不做了' };

/** 结论行后面那半句：Pi 做到了哪一步。 */
export function outcomeText(outcome, conclusion) {
  if (!outcome?.state) return '';
  if (outcome.issue) return `建好了 issue #${outcome.issue.id}，${ISSUE_STATUS[outcome.issue.status] || outcome.issue.status}`;
  switch (outcome.state) {
    case 'waiting': return conclusion === 'reply_draft' ? '草稿拟好了，等你发' : '等你点头';
    case 'replied': return '你已经回过了，草稿收起来了';
    case 'declined': return '你没要';
    case 'open': return '待办还开着';
    case 'closed': return '待办处理完了';
    case 'done': return conclusion === 'reminder' ? '提醒设好了' : '做完了';
    default: return '';
  }
}

export function outcomeMap(circle) {
  return new Map((circle?.outcomes || []).map(item => [item.decision_id, item]));
}

/** "Pi 认识的 X"里要说的几行。 */
export function personLines(person) {
  if (!person) return [];
  const lines = [];
  if (person.projects?.length) lines.push(`在 ${person.projects.map(item => (item.role ? `${item.name}（${item.role}）` : item.name)).join('、')}`);
  if (person.chats || person.messages) lines.push(`${person.chats} 个会话里找过你，共 ${person.messages} 条消息`);
  return lines;
}

export const TELL_HINTS = ['不是这个项目，是 …', '他是做落地页的', '这个人的闲聊都不用管'];
