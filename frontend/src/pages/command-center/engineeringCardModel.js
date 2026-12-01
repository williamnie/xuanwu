import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

// 待我处理的"工程活"卡片与顶部汇报（docs/design/personal-agent-experience.md 5.1）。纯函数，组件只渲染。

export function engineeringView(inbox) {
  const head = [tx('s.command-center.engineeringCardModel.1'), inbox?.sender, inbox?.chat?.label, shortTime(inbox?.sent_at)].filter(Boolean).join(' · ');
  const project = inbox?.project_name || inbox?.project_id || '';
  const why = [inbox?.reason, inbox?.project_summary ? tx('s.command-center.engineeringCardModel.2', { project_summary: inbox.project_summary }) : ''].filter(Boolean).join(tx('s.command-center.engineeringCardModel.3'));
  return {
    label: head,
    project,
    did: tx('s.command-center.engineeringCardModel.6', { value: inbox?.issue_id, value2: inbox?.plan ? tx('s.command-center.engineeringCardModel.4', { plan: inbox.plan }) : tx('s.command-center.engineeringCardModel.5') }),
    why: project ? tx('s.command-center.engineeringCardModel.8', { project, value: why || tx('s.command-center.engineeringCardModel.7'), confidenceNote: confidenceNote(inbox?.project_confidence) }) : '',
  };
}

function confidenceNote(value) {
  const confidence = Number(value);
  if (!Number.isFinite(confidence) || confidence <= 0) return '';
  return confidence < 0.6 ? tx('s.command-center.engineeringCardModel.9') : '';
}

export const ENGINEERING_ACTIONS = [
  { id: 'start', label: tx('s.command-center.engineeringCardModel.10') },
  { id: 'open', label: tx('s.command-center.engineeringCardModel.11') },
  { id: 'project', label: tx('s.command-center.engineeringCardModel.12') },
  { id: 'cancel', label: tx('s.command-center.engineeringCardModel.13') },
];

export function engineeringSuccess(action, project = '') {
  return ({ start: tx('s.command-center.engineeringCardModel.14'), cancel: tx('s.command-center.engineeringCardModel.15'), project: tx('s.command-center.engineeringCardModel.16', { project }) })[action] || tx('s.command-center.engineeringCardModel.17');
}

function shortTime(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(getAppLocale(), withAppTimeZone({ hour: '2-digit', minute: '2-digit', hour12: false }));
}

/** 顶部一句汇报："上次简报以来收到 48 条消息，3 件需要你，其余的我处理了。" */
export function digestSentence(digest, needsYou) {
  if (!digest) return '';
  const head = digest.new_messages > 0 ? tx('s.command-center.engineeringCardModel.18', { sinceLabel: sinceLabel(digest.window_start), new_messages: digest.new_messages }) : tx('s.command-center.engineeringCardModel.19', { sinceLabel: sinceLabel(digest.window_start) });
  const need = needsYou > 0 ? tx('s.command-center.engineeringCardModel.20', { needsYou }) : tx('s.command-center.engineeringCardModel.21');
  const rest = digest.new_messages > 0 && handledCount(digest) > 0 ? tx('s.command-center.engineeringCardModel.22') : '';
  const triaging = digest.triaging > 0 ? tx('s.command-center.engineeringCardModel.23', { triaging: digest.triaging }) : '';
  return tx('s.command-center.engineeringCardModel.24', { head, need, rest, triaging });
}

function sinceLabel(windowStart) {
  const start = new Date(windowStart || '');
  if (Number.isNaN(start.getTime())) return tx('s.command-center.engineeringCardModel.25');
  const hours = Math.round((Date.now() - start.getTime()) / 3_600_000);
  return hours <= 1 ? tx('s.command-center.engineeringCardModel.26') : hours >= 23 && hours <= 25 ? tx('s.command-center.engineeringCardModel.27') : tx('s.command-center.engineeringCardModel.28', { hours });
}

export function handledCount(digest) {
  const handled = digest?.handled || {};
  return (handled.ignored || 0) + (handled.remembered || 0) + (handled.auto_done || 0) + (handled.replied_by_you || 0) + (handled.closed_by_reply || 0);
}

/** "我替你处理了"折叠行。 */
export function handledLine(digest) {
  const handled = digest?.handled || {};
  return [
    handled.ignored ? tx('s.command-center.engineeringCardModel.29', { ignored: handled.ignored }) : '',
    handled.auto_done ? tx('s.command-center.engineeringCardModel.30', { auto_done: handled.auto_done }) : '',
    handled.replied_by_you ? tx('s.command-center.engineeringCardModel.31', { replied_by_you: handled.replied_by_you }) : '',
    handled.closed_by_reply ? tx('s.command-center.engineeringCardModel.32', { closed_by_reply: handled.closed_by_reply }) : '',
    handled.remembered ? tx('s.command-center.engineeringCardModel.33', { remembered: handled.remembered }) : '',
  ].filter(Boolean).join(' · ');
}

/** 关掉的那一次怎么说："把页面部署到 dev（你说"部署好了"）"。 */
export function closedLine(record) {
  const titles = (record?.items || []).map(item => item.title).filter(Boolean).join(tx('s.command-center.engineeringCardModel.34'));
  return record?.why ? tx('s.command-center.engineeringCardModel.35', { titles, why: record.why }) : titles;
}
