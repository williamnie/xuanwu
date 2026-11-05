import { request } from './base.js';

// 圈子（docs/design/personal-agent-experience.md 5.3）。
const post = (path, body = {}) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const circleApi = {
  projects: () => request('/api/circle/projects'),
  draftAll: () => post('/api/circle/projects/draft-all'),
  confirmGuesses: id => post(`/api/circle/projects/${encodeURIComponent(id)}/confirm-guesses`),
  people: () => request('/api/circle/people'),
};

// 消息页右侧与"告诉 Pi"（5.4）。
export const tellApi = {
  chat: chatId => request(`/api/circle/chats/${encodeURIComponent(chatId)}`),
  tell: (text, chatId) => request('/api/pi/tell', { method: 'POST', body: JSON.stringify({ text, chat_id: chatId || 0 }) }),
  undo: undoId => request('/api/pi/tell/undo', { method: 'POST', body: JSON.stringify({ undo_id: undoId }) }),
};
