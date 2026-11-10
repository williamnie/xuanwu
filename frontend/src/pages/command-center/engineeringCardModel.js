import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';

// 待我处理的"工程活"卡片与顶部汇报（docs/design/personal-agent-experience.md 5.1）。纯函数，组件只渲染。

export function engineeringView(inbox) {
  const head = ['工程活', inbox?.sender, inbox?.chat?.label, shortTime(inbox?.sent_at)].filter(Boolean).join(' · ');
  const project = inbox?.project_name || inbox?.project_id || '';
  const why = [inbox?.reason, inbox?.project_summary ? `名片：${inbox.project_summary}` : ''].filter(Boolean).join('；');
  return {
    label: head,
    project,
    did: `我已经建好 issue #${inbox?.issue_id}${inbox?.plan ? `：${inbox.plan}` : '。'}`,
    why: project ? `为什么是 ${project}：${why || '分拣按会话和消息内容判断的'}${confidenceNote(inbox?.project_confidence)}` : '',
  };
}

function confidenceNote(value) {
  const confidence = Number(value);
  if (!Number.isFinite(confidence) || confidence <= 0) return '';
  return confidence < 0.6 ? '（不太确定，最好看一眼）' : '';
}

export const ENGINEERING_ACTIONS = [
  { id: 'start', label: '开始' },
  { id: 'open', label: '先看 issue' },
  { id: 'project', label: '项目不对' },
  { id: 'cancel', label: '不用做' },
];

export function engineeringSuccess(action, project = '') {
  return ({ start: '已开始，进入执行队列', cancel: '好的，这件不做了', project: `已改到 ${project}` })[action] || '已处理';
}

function shortTime(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(getAppLocale(), withAppTimeZone({ hour: '2-digit', minute: '2-digit', hour12: false }));
}

/** 顶部一句汇报："上次简报以来收到 48 条消息，3 件需要你，其余的我处理了。" */
export function digestSentence(digest, needsYou) {
  if (!digest) return '';
  const head = digest.new_messages > 0 ? `${sinceLabel(digest.window_start)}收到 ${digest.new_messages} 条消息` : `${sinceLabel(digest.window_start)}没有新消息`;
  const need = needsYou > 0 ? `${needsYou} 件收件事项需要你` : '收件箱暂无待处理事项';
  const rest = digest.new_messages > 0 && handledCount(digest) > 0 ? '，其余的我处理了' : '';
  const triaging = digest.triaging > 0 ? `还有 ${digest.triaging} 段对话在分拣。` : '';
  return `${head}，${need}${rest}。${triaging}`;
}

function sinceLabel(windowStart) {
  const start = new Date(windowStart || '');
  if (Number.isNaN(start.getTime())) return '最近';
  const hours = Math.round((Date.now() - start.getTime()) / 3_600_000);
  return hours <= 1 ? '最近一小时' : hours >= 23 && hours <= 25 ? '最近 24 小时' : `最近 ${hours} 小时`;
}

export function handledCount(digest) {
  const handled = digest?.handled || {};
  return (handled.ignored || 0) + (handled.remembered || 0) + (handled.auto_done || 0) + (handled.replied_by_you || 0) + (handled.closed_by_reply || 0);
}

/** "我替你处理了"折叠行。 */
export function handledLine(digest) {
  const handled = digest?.handled || {};
  return [
    handled.ignored ? `${handled.ignored} 条闲聊没管` : '',
    handled.auto_done ? `${handled.auto_done} 件自动做了（含建好的 issue）` : '',
    handled.replied_by_you ? `${handled.replied_by_you} 件你已经回过了，草稿我收起来了` : '',
    handled.closed_by_reply ? `${handled.closed_by_reply} 件你说办完了，我关掉了` : '',
    handled.remembered ? `记住了 ${handled.remembered} 件事` : '',
  ].filter(Boolean).join(' · ');
}

/** 关掉的那一次怎么说："把页面部署到 dev（你说"部署好了"）"。 */
export function closedLine(record) {
  const titles = (record?.items || []).map(item => item.title).filter(Boolean).join('、');
  return record?.why ? `${titles}（${record.why}）` : titles;
}
