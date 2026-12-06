import { useEffect, useState } from 'react';
import { voiceSettingsApi } from '../api/voiceSettings.js';
import { Field } from './PiSettingsFields.jsx';
import './VoiceSettingsPanel.css';
import { tx } from '../i18n/tx.js';

const fields = data => ({
  asr_base_url: data.asr_base_url || '',
  asr_model: data.asr_model || '',
  tts_base_url: data.tts_base_url || '',
  tts_model: data.tts_model || '',
  tts_voice: data.tts_voice || '',
  auto_speak: data.auto_speak !== false,
});

const emptyDraft = {
  asr_base_url: '',
  asr_model: '',
  tts_base_url: '',
  tts_model: '',
  tts_voice: '',
  auto_speak: true,
};

function sourceLabel(source) {
  if (source === 'settings') return tx('s.VoiceSettingsPanel.16');
  if (source === 'env') return tx('s.VoiceSettingsPanel.17');
  if (source === 'asr') return tx('s.VoiceSettingsPanel.18');
  return tx('s.VoiceSettingsPanel.19');
}

export default function VoiceSettingsPanel() {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(emptyDraft);
  const [asrKey, setAsrKey] = useState('');
  const [ttsKey, setTtsKey] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    voiceSettingsApi.get().then(data => {
      if (active) {
        setSaved(data);
        setDraft(fields(data));
      }
    }).catch(err => {
      if (active) setError(err.message);
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [reload]);

  const dirty = Boolean(
    saved && (asrKey || ttsKey || JSON.stringify(draft) !== JSON.stringify(fields(saved))),
  );

  const update = (name, value) => {
    setDraft(current => ({ ...current, [name]: value }));
    setStatus('');
    setError('');
  };

  const save = async event => {
    event.preventDefault();
    if (busy || !saved) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const data = await voiceSettingsApi.save({
        ...draft,
        asr_api_key: asrKey,
        tts_api_key: ttsKey,
      });
      setSaved(data);
      setDraft(fields(data));
      setAsrKey('');
      setTtsKey('');
      setStatus(tx('s.VoiceSettingsPanel.1'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const testTarget = async target => {
    if (busy || !saved || dirty) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const data = await voiceSettingsApi.test(target);
      if (target === 'asr') {
        setStatus(tx('s.VoiceSettingsPanel.2', { model: data.model || '' }));
      } else {
        setStatus(tx('s.VoiceSettingsPanel.3', { bytes: data.bytes ?? 0 }));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const asrEnabled = Boolean(saved?.effective?.asr_enabled);
  const ttsEnabled = Boolean(saved?.effective?.tts_enabled);

  return (
    <section className="voice-settings" aria-labelledby="voice-settings-title">
      <h2 id="voice-settings-title">{tx('s.VoiceSettingsPanel.4')}</h2>
      <p>{tx('s.VoiceSettingsPanel.5')}</p>
      <form onSubmit={save}>
        <div className="voice-settings__group">
          <div className="voice-settings__group-head">
            <span className="ds-mono-label">ASR · {tx('s.VoiceSettingsPanel.6')}</span>
            {saved && <span className="ds-mono-label">{sourceLabel(saved.effective?.asr_source)}</span>}
          </div>
          <div className="voice-settings__fields">
            <Field label="ASR Base URL" hint={tx('s.VoiceSettingsPanel.8')}>
              <input
                className="form-control"
                type="url"
                placeholder="https://api.openai.com/v1"
                value={draft.asr_base_url}
                disabled={busy || !saved}
                onChange={event => update('asr_base_url', event.target.value)}
              />
            </Field>
            <Field
              label="ASR API Key"
              hint={saved?.asr_api_key_configured ? tx('s.VoiceSettingsPanel.9') : tx('s.VoiceSettingsPanel.10')}
            >
              <input
                className="form-control"
                type="password"
                autoComplete="new-password"
                value={asrKey}
                disabled={busy || !saved}
                onChange={event => { setAsrKey(event.target.value); setStatus(''); setError(''); }}
              />
            </Field>
            <Field label="ASR Model" hint={tx('s.VoiceSettingsPanel.11')}>
              <input
                className="form-control"
                type="text"
                placeholder="whisper-1"
                value={draft.asr_model}
                disabled={busy || !saved}
                onChange={event => update('asr_model', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div className="voice-settings__group">
          <div className="voice-settings__group-head">
            <span className="ds-mono-label">TTS · {tx('s.VoiceSettingsPanel.7')}</span>
            {saved && <span className="ds-mono-label">{sourceLabel(saved.effective?.tts_source)}</span>}
          </div>
          <div className="voice-settings__fields">
            <Field label="TTS Base URL" hint={tx('s.VoiceSettingsPanel.12')}>
              <input
                className="form-control"
                type="url"
                placeholder="https://api.openai.com/v1"
                value={draft.tts_base_url}
                disabled={busy || !saved}
                onChange={event => update('tts_base_url', event.target.value)}
              />
            </Field>
            <Field
              label="TTS API Key"
              hint={saved?.tts_api_key_configured ? tx('s.VoiceSettingsPanel.9') : tx('s.VoiceSettingsPanel.13')}
            >
              <input
                className="form-control"
                type="password"
                autoComplete="new-password"
                value={ttsKey}
                disabled={busy || !saved}
                onChange={event => { setTtsKey(event.target.value); setStatus(''); setError(''); }}
              />
            </Field>
            <Field label="TTS Model" hint={tx('s.VoiceSettingsPanel.14')}>
              <input
                className="form-control"
                type="text"
                placeholder="tts-1"
                value={draft.tts_model}
                disabled={busy || !saved}
                onChange={event => update('tts_model', event.target.value)}
              />
            </Field>
            <Field label="TTS Voice" hint={tx('s.VoiceSettingsPanel.15')}>
              <input
                className="form-control"
                type="text"
                placeholder="alloy"
                value={draft.tts_voice}
                disabled={busy || !saved}
                onChange={event => update('tts_voice', event.target.value)}
              />
            </Field>
          </div>
          <label className="voice-settings__toggle">
            <input
              type="checkbox"
              role="switch"
              checked={draft.auto_speak}
              disabled={busy || !saved}
              onChange={event => update('auto_speak', event.target.checked)}
            />
            <span className="ds-mono-label">{tx('s.VoiceSettingsPanel.25')}</span>
          </label>
        </div>

        <div className="voice-settings__actions">
          <button className="btn btn-secondary" type="submit" disabled={busy || !saved}>
            {tx('s.VoiceSettingsPanel.20')}
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            disabled={busy || !saved || dirty || !asrEnabled}
            onClick={() => testTarget('asr')}
          >
            {tx('s.VoiceSettingsPanel.21')}
          </button>
          <button
            className="btn btn-secondary"
            type="button"
            disabled={busy || !saved || dirty || !ttsEnabled}
            onClick={() => testTarget('tts')}
          >
            {tx('s.VoiceSettingsPanel.22')}
          </button>
          {!saved && !busy && (
            <button
              className="btn btn-secondary"
              type="button"
              onClick={() => { setBusy(true); setError(''); setReload(value => value + 1); }}
            >
              {tx('s.VoiceSettingsPanel.23')}
            </button>
          )}
        </div>
      </form>
      {busy && <p role="status">{tx('s.VoiceSettingsPanel.24')}</p>}
      {status && <p role="status">{status}</p>}
      {error && <p className="voice-settings__error" role="alert">{error}</p>}
    </section>
  );
}
