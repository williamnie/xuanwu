import { formatDateTime } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

const MAX_RELATED_WORK_LINKS = 8;
const PLACEHOLDER_TITLES = new Set(['', 'New conversation', '新建对话', 'Runner']);

export function displayPiConversationTitle(conversation = null, t = null) {
  const title = cleanText(conversation?.title);
  let fallback = '';
  if (PLACEHOLDER_TITLES.has(title)) {
    fallback = conversation?.created_at ? copy(t, 'chat.chat', 'Chat') : copy(t, 'chat.new', 'New chat');
  } else if (/^Feishu\s*·\s*(?:oc_|ou_|om_|chat[-_:])/i.test(title)) {
    fallback = copy(t, 'chat.feishuChat', 'Feishu chat');
  } else if (/^(Telegram\s*·\s*-?\d+|DingTalk\s*·\s*(?:cid|od[-_])\S+)$/i.test(title)) {
    fallback = title.split('·')[0].trim();
  }
  if (fallback) {
    const at = conversation?.created_at;
    return at ? `${fallback} · ${formatDateTime(at, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : fallback;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(title)) return copy(t, 'chat.chat', 'Chat');
  return title;
}

export function piChatStatusSummary({ conversation = null, error = '', loading = false, sending = false, t = null, transcript = [] } = {}) {
  const messages = Array.isArray(transcript) ? transcript : [];
  const detail = messageCountLabel(messages.length, t);
  if (error) return { detail: copy(t, 'chat.status.retryDetail', tx('s.piChatPresentation.1')), label: copy(t, 'chat.status.retry', tx('s.piChatPresentation.2')), tone: 'error' };
  if (loading) return { detail: copy(t, 'chat.status.loadingDetail', tx('s.piChatPresentation.3')), label: copy(t, 'chat.status.loading', tx('s.piChatPresentation.4')), tone: 'running' };
  if (sending || conversation?.runtime_status === 'running') return { detail: copy(t, 'chat.status.sendingDetail', tx('s.piChatPresentation.5')), label: copy(t, 'chat.status.sending', tx('s.piChatPresentation.6')), tone: 'running' };
  if (!conversation) return { detail: copy(t, 'chat.status.startDetail', tx('s.piChatPresentation.7')), label: copy(t, 'chat.status.ready', tx('s.piChatPresentation.8')), tone: 'idle' };
  if (messages.at(-1)?.role === 'error' || ['error', 'failed'].includes(cleanText(conversation.status).toLowerCase())) {
    return { detail: copy(t, 'chat.status.incompleteDetail', tx('s.piChatPresentation.9')), label: copy(t, 'chat.status.incomplete', tx('s.piChatPresentation.10')), tone: 'error' };
  }
  if (['archived', 'closed'].includes(cleanText(conversation.status).toLowerCase())) {
    return { detail, label: copy(t, 'chat.status.archived', tx('s.piChatPresentation.11')), tone: 'idle' };
  }
  if (messages.length === 0) return { detail: copy(t, 'chat.status.waitingDetail', tx('s.piChatPresentation.12')), label: copy(t, 'chat.status.waiting', tx('s.piChatPresentation.13')), tone: 'idle' };
  return { detail, label: copy(t, 'chat.status.updated', tx('s.piChatPresentation.14')), tone: 'ready' };
}

export function sortPiConversationsByActivity(conversations = []) {
  return [...(Array.isArray(conversations) ? conversations : [])].sort((left, right) => {
    const leftRunning = left?.runtime_status === 'running';
    const rightRunning = right?.runtime_status === 'running';
    if (leftRunning !== rightRunning) return leftRunning ? -1 : 1;
    const leftActivity = cleanText(left?.last_activity_at || left?.updated_at || left?.created_at);
    const rightActivity = cleanText(right?.last_activity_at || right?.updated_at || right?.created_at);
    return rightActivity.localeCompare(leftActivity) || cleanText(left?.id).localeCompare(cleanText(right?.id));
  });
}

export function isPiConversationArchived(conversation = null) {
  return ['archived', 'closed'].includes(cleanText(conversation?.status).toLowerCase());
}

export function visiblePiConversations(conversations = []) {
  return (Array.isArray(conversations) ? conversations : []).filter((conversation) => !isPiConversationArchived(conversation));
}

export function piChatWorkLinks(transcript = []) {
  const links = new Map();
  for (const item of Array.isArray(transcript) ? transcript : []) {
    addMetadataWorkLinks(links, item?.meta);
    addTextWorkLinks(links, item?.text);
    if (links.size >= MAX_RELATED_WORK_LINKS) break;
  }
  return [...links.values()].slice(0, MAX_RELATED_WORK_LINKS);
}

function addMetadataWorkLinks(links, meta) {
  if (!meta || typeof meta !== 'object') return;
  asArray(meta.work_id).concat(asArray(meta.work_ids)).forEach(value => addCanonicalWorkLink(links, value));
  asArray(meta.issue_id).concat(asArray(meta.issue_ids)).forEach(value => addIssueWorkLink(links, value));
}

function addTextWorkLinks(links, value) {
  const text = cleanText(value);
  if (!text) return;
  for (const match of text.matchAll(/\bxw:work:[a-z0-9_-]+:[a-z0-9._-]+\b/gi)) {
    addCanonicalWorkLink(links, match[0]);
  }
  for (const match of text.matchAll(/(?:\bWork\b|\bissue\b)\s*#?\s*([1-9]\d*)\b/gi)) {
    addIssueWorkLink(links, match[1]);
  }
  for (const match of text.matchAll(/(^|[^\w])#([1-9]\d*)\b/g)) {
    addIssueWorkLink(links, match[2]);
  }
}

function addCanonicalWorkLink(links, value) {
  const id = cleanText(value);
  if (!/^xw:work:[a-z0-9_-]+:[a-z0-9._-]+$/i.test(id) || links.has(id)) return;
  const issueMatch = /^xw:work:issues:([1-9]\d*)$/i.exec(id);
  links.set(id, { id, label: issueMatch ? `Work #${issueMatch[1]}` : compactWorkLabel(id) });
}

function addIssueWorkLink(links, value) {
  const issueID = Number(value);
  if (!Number.isSafeInteger(issueID) || issueID <= 0) return;
  addCanonicalWorkLink(links, `xw:work:issues:${issueID}`);
}

function compactWorkLabel(id) {
  const suffix = id.split(':').at(-1) || id;
  return `Work ${suffix.length > 18 ? `${suffix.slice(0, 9)}…${suffix.slice(-6)}` : suffix}`;
}

function messageCountLabel(count, t) {
  return count > 0 ? copy(t, 'chat.status.messageCount', tx('s.piChatPresentation.15', { count }), { count }) : copy(t, 'chat.status.noMessages', tx('s.piChatPresentation.16'));
}

function copy(t, key, fallback, variables) {
  return typeof t === 'function' ? t(key, variables) : fallback;
}

function asArray(value) {
  return Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value];
}

function cleanText(value) {
  return String(value ?? '').trim();
}
