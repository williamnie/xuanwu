import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw, Save, Sparkles } from 'lucide-react';
import { soulApi } from '../../api/soul.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { message } from '../../store/toastStore';
import { compileSoul, SOUL_MAX_CHARS, soulLength, soulTriageSectionStatus, soulTriageSummary } from './soulCompile.js';
import SoulHistory from './SoulHistory.jsx';
import '../settings-styles/soul.css';
import '../settings-styles/more-disclosure.css';
import { tx } from '../../i18n/tx.js';

// TD-7 / TD-5：用户写的 Soul。左侧编辑原文，右侧是 Pi 实际看到的编译结果，下方是分拣只读的两节与历史版本。
export default function SoulSettingsPanel() {
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState('');
  const [conflictDraft, setConflictDraft] = useState(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await soulApi.get();
      setSaved(next);
      setDraft(next.content);
      setError('');
      setHistoryKey(key => key + 1);
      return next;
    } catch (loadError) {
      setError(loadError.message || tx('s.soul.SoulSettingsPanel.1'));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const dirty = Boolean(saved) && draft !== saved.content;
  const chars = soulLength(draft);
  const tooLong = chars > SOUL_MAX_CHARS;
  const preview = useMemo(() => {
    if (!saved) return null;
    if (!dirty) return { compiled: saved.compiled, triage: saved.triage_summary, sections: saved.triage_sections };
    return { compiled: compileSoul(draft), triage: soulTriageSummary(draft), sections: soulTriageSectionStatus(draft) };
  }, [dirty, draft, saved]);

  const handleConflict = async (pending) => {
    await load();
    setConflictDraft(pending);
    message.error(tx('s.soul.SoulSettingsPanel.2'));
  };

  const save = async (event) => {
    event.preventDefault();
    if (!saved || saving || !dirty || tooLong) return;
    setSaving(true);
    try {
      await soulApi.save(draft, saved.revision);
      setConflictDraft(null);
      message.success(tx('s.soul.SoulSettingsPanel.3'));
      await load();
    } catch (saveError) {
      if (saveError?.status === 409) await handleConflict(draft);
      else message.error(saveError.message || tx('s.soul.SoulSettingsPanel.4'));
    } finally {
      setSaving(false);
    }
  };

  const revert = async (revision) => {
    if (!saved || saving || dirty) return;
    setSaving(true);
    try {
      await soulApi.revert(revision, saved.revision);
      setConflictDraft(null);
      message.success(tx('s.soul.SoulSettingsPanel.5', { revision }));
      await load();
    } catch (revertError) {
      if (revertError?.status === 409) await handleConflict(null);
      else message.error(revertError.message || tx('s.soul.SoulSettingsPanel.6'));
    } finally {
      setSaving(false);
    }
  };

  const exportMarkdown = () => {
    const content = saved.content.endsWith('\n') ? saved.content : `${saved.content}\n`;
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
    const link = Object.assign(document.createElement('a'), { download: `soul-r${saved.revision}.md`, href: url });
    link.click();
    URL.revokeObjectURL(url);
  };

  if (loading && !saved) return <PanelLoader label={tx('s.soul.SoulSettingsPanel.7')} />;
  if (!saved) return <div className="settings-inline-error" role="alert">{error || tx('s.soul.SoulSettingsPanel.8')}</div>;

  return (
    <form className="soul-settings-panel" onSubmit={save}>
      <header className="settings-product-header">
        <h3><Sparkles size={15} /> Soul</h3>
        <span className="ds-mono-label">{saved.is_default ? 'DEFAULT TEMPLATE' : `REV ${saved.revision}`}</span>
      </header>
      <p className="soul-boundary-notice">{tx('s.soul.SoulSettingsPanel.9')}</p>
      {conflictDraft !== null ? (
        <div className="soul-conflict-notice" role="status">
          <strong>{tx('s.soul.SoulSettingsPanel.10')}</strong>
          <span>{tx('s.soul.SoulSettingsPanel.11')}</span>
          <details><summary>{tx('s.soul.SoulSettingsPanel.12')}</summary><pre>{conflictDraft}</pre></details>
          <div>
            <button className="btn btn-secondary" onClick={() => { setDraft(conflictDraft); setConflictDraft(null); }} type="button">{tx('s.soul.SoulSettingsPanel.13')}</button>
            <button className="btn btn-secondary" onClick={() => setConflictDraft(null)} type="button">{tx('s.soul.SoulSettingsPanel.14')}</button>
          </div>
        </div>
      ) : null}
      <div className="soul-editor-grid">
        <label className="soul-pane">
          <span className="soul-pane__head"><span className="ds-mono-label">SOUL.MD</span><span className={tooLong ? 'soul-count soul-count--over' : 'soul-count'}>{chars} / {SOUL_MAX_CHARS}</span></span>
          <textarea aria-label={tx('s.soul.SoulSettingsPanel.15')} className="form-control soul-editor" onChange={event => setDraft(event.target.value)} spellCheck={false} value={draft} />
        </label>
        <div className="soul-pane">
          <span className="soul-pane__head"><span className="ds-mono-label">{tx('s.soul.SoulSettingsPanel.16')}</span><span className="soul-count">{dirty ? tx('s.soul.SoulSettingsPanel.17') : tx('s.soul.SoulSettingsPanel.18')}</span></span>
          {preview.compiled
            ? <pre className="soul-preview">{preview.compiled}</pre>
            : <p className="soul-empty">{tx('s.soul.SoulSettingsPanel.19')}</p>}
        </div>
      </div>
      <section className="soul-pane">
        <span className="soul-pane__head"><span className="ds-mono-label">TRIAGE</span><span className="soul-count">{tx('s.soul.SoulSettingsPanel.20')}</span></span>
        {preview.sections.filter(section => !section.found).map(section => (
          <p className="soul-warning" key={section.title}>{tx('s.soul.SoulSettingsPanel.21')}{section.title}{tx('s.soul.SoulSettingsPanel.22')} {section.title}{tx('s.soul.SoulSettingsPanel.23')}</p>
        ))}
        {preview.triage
          ? <pre className="soul-preview soul-preview--compact">{preview.triage}</pre>
          : <p className="soul-empty">{tx('s.soul.SoulSettingsPanel.24')}</p>}
      </section>
      <div className="soul-save-row">
        <span>{tooLong ? tx('s.soul.SoulSettingsPanel.25', { SOUL_MAX_CHARS }) : dirty ? tx('s.soul.SoulSettingsPanel.26') : tx('s.soul.SoulSettingsPanel.27')}</span>
        <button className="btn btn-secondary" disabled={!dirty || saving} onClick={() => setDraft(saved.content)} type="button"><RotateCcw size={14} />{tx('s.soul.SoulSettingsPanel.28')}</button>
        <button className="btn btn-secondary" disabled={saved.is_default} onClick={exportMarkdown} type="button"><Download size={14} />{tx('s.soul.SoulSettingsPanel.29')}</button>
        <button className="btn btn-secondary" disabled={saving || !dirty || tooLong} type="submit"><Save size={14} />{saving ? tx('s.soul.SoulSettingsPanel.30') : tx('s.soul.SoulSettingsPanel.31')}</button>
      </div>
      <SoulHistory currentRevision={saved.revision} disabled={saving || dirty} key={historyKey} onRevert={revert} />
    </form>
  );
}
