import { authHeader, getAuthToken } from './authToken.js';
import { ApiError } from './errors.js';
import { storedLanguage } from '../i18n/translations.js';
import { tx } from '../i18n/tx.js';

const API_BASE = import.meta.env?.VITE_API_BASE_URL || '';
const inflightGetRequests = new Map();
const sharedReads = new Map();

// 仅项目、节点和上手进度使用短期共享读取；详情和实时状态沿用普通 GET。
export function sharedRead(path, maxAge, { fresh = false } = {}) {
  const token = getAuthToken();
  const language = storedLanguage();
  const previous = sharedReads.get(path);
  if (previous && previous.token === token && previous.language === language &&
      (previous.pending || (!fresh && performance.now() < previous.expires))) {
    return previous.result;
  }
  const entry = { token, language, pending: true };
  sharedReads.set(path, entry);
  entry.result = executeRequest(path, {}).then(value => {
    if (token !== getAuthToken() || language !== storedLanguage()) {
      throw new DOMException(tx('s.api.base.1'), 'AbortError');
    }
    // 写入或 SSE 已使旧读失效时，迟到的响应也必须交付最新值。
    if (sharedReads.get(path) !== entry) return sharedRead(path, maxAge);
    entry.pending = false;
    entry.expires = performance.now() + maxAge;
    return value;
  }).catch(error => {
    if (sharedReads.get(path) === entry) sharedReads.delete(path);
    throw error;
  });
  return entry.result;
}

export function invalidateSharedRead(path) {
  sharedReads.delete(path);
}

/** @param {string} path @param {import('./types.js').ApiRequestOptions} [options] */
export async function request(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const dedupeKey = method === 'GET' && !options.signal ? `${API_BASE}${path}` : '';
  if (dedupeKey && inflightGetRequests.has(dedupeKey)) {
    return inflightGetRequests.get(dedupeKey);
  }
  const pending = executeRequest(path, options);
  if (!dedupeKey) {
    const result = await pending;
    if (method !== 'GET' && method !== 'HEAD') sharedReads.clear();
    return result;
  }
  inflightGetRequests.set(dedupeKey, pending);
  try {
    return await pending;
  } finally {
    if (inflightGetRequests.get(dedupeKey) === pending) inflightGetRequests.delete(dedupeKey);
  }
}

async function executeRequest(path, options) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Codex-Client': 'xuanwu-web',
      'Accept-Language': storedLanguage(),
      ...authHeader(),
      ...options.headers,
    },
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  if (response.status === 204) {
    return null;
  }

  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export async function uploadImage(file) {
  const formData = new FormData();
  formData.append('file', file);
  const response = await fetch(`${API_BASE}/api/uploads/images`, {
    method: 'POST',
    headers: { ...authHeader(), 'Accept-Language': storedLanguage() },
    body: formData,
  });
  if (!response.ok) {
    throw await responseError(response);
  }
  return response.json();
}

/** 对话附件（2026-11-28）：图片或任意文件，hub 按内容识别图片。 */
export async function uploadAttachment(file) {
  const formData = new FormData();
  formData.append('file', file);
  const response = await fetch(`${API_BASE}/api/uploads/files`, {
    method: 'POST',
    headers: { ...authHeader(), 'Accept-Language': storedLanguage() },
    body: formData,
  });
  if (!response.ok) {
    throw await responseError(response);
  }
  return response.json();
}

/** 带登录头取一个文件（附件预览 / 下载用；<img> 自己带不上 Bearer 头）。 */
export async function fetchBlob(path) {
  const response = await fetch(`${API_BASE}${path}`, { headers: { ...authHeader(), 'Accept-Language': storedLanguage() } });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

async function responseError(response) {
  return new ApiError(await readErrorMessage(response), response.status);
}

async function readErrorMessage(response) {
  const text = await response.text();
  if (!text) {
    return tx('s.api.base.2', { status: response.status });
  }

  try {
    const data = JSON.parse(text);
    return data.message || tx('s.api.base.2', { status: response.status });
  } catch {
    return text;
  }
}
