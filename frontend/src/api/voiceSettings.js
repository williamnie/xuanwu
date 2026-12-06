import { apiUrl, request } from './base.js';
import { authHeader } from './authToken.js';
import { tx } from '../i18n/tx.js';

const path = '/api/settings/voice';

export const voiceSettingsApi = {
  get: () => request(path),
  save: ({
    asr_base_url,
    asr_api_key,
    clear_asr_api_key,
    asr_model,
    tts_base_url,
    tts_api_key,
    clear_tts_api_key,
    tts_model,
    tts_voice,
    auto_speak,
  }) => request(path, {
    method: 'PUT',
    body: JSON.stringify({
      asr_base_url,
      asr_model,
      tts_base_url,
      tts_model,
      tts_voice,
      ...(typeof auto_speak === 'boolean' ? { auto_speak } : {}),
      ...(asr_api_key?.trim() ? { asr_api_key: asr_api_key.trim() } : {}),
      ...(clear_asr_api_key ? { clear_asr_api_key: true } : {}),
      ...(tts_api_key?.trim() ? { tts_api_key: tts_api_key.trim() } : {}),
      ...(clear_tts_api_key ? { clear_tts_api_key: true } : {}),
    }),
  }),
  test: async (target) => {
    const response = await fetch(apiUrl(`${path}/test`), {
      method: 'POST',
      headers: { ...authHeader(), 'Content-Type': 'application/json', 'X-Codex-Client': 'xuanwu-web' },
      body: JSON.stringify({ target }),
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!response.ok) throw new Error(data?.error ?? data?.message ?? (text || tx('s.api.webSearch.1', { status: response.status })));
    return data;
  },
};
