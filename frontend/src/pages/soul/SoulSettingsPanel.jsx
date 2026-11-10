import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw, Save, Sparkles } from 'lucide-react';
import { soulApi } from '../../api/soul.js';
import { PanelLoader } from '../../components/TurtleLoader';
import { message } from '../../store/toastStore';
import { compileSoul, SOUL_MAX_CHARS, soulLength, soulTriageSectionStatus, soulTriageSummary } from './soulCompile.js';
import SoulHistory from './SoulHistory.jsx';
import '../settings-styles/soul.css';
import '../settings-styles/more-disclosure.css';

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
      setError(loadError.message || '读取 Soul 失败');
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
    message.error('Soul 已在别处更新；已加载最新版本，你的草稿保留在上方供比较');
  };

  const save = async (event) => {
    event.preventDefault();
    if (!saved || saving || !dirty || tooLong) return;
    setSaving(true);
    try {
      await soulApi.save(draft, saved.revision);
      setConflictDraft(null);
      message.success('Soul 已保存');
      await load();
    } catch (saveError) {
      if (saveError?.status === 409) await handleConflict(draft);
      else message.error(saveError.message || '保存 Soul 失败');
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
      message.success(`已回滚到版本 ${revision}（产生新版本）`);
      await load();
    } catch (revertError) {
      if (revertError?.status === 409) await handleConflict(null);
      else message.error(revertError.message || '回滚失败');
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

  if (loading && !saved) return <PanelLoader label="正在读取 Soul…" />;
  if (!saved) return <div className="settings-inline-error" role="alert">{error || 'Soul 暂不可用'}</div>;

  return (
    <form className="soul-settings-panel" onSubmit={save}>
      <header className="settings-product-header">
        <h3><Sparkles size={15} /> Soul</h3>
        <span className="ds-mono-label">{saved.is_default ? 'DEFAULT TEMPLATE' : `REV ${saved.revision}`}</span>
      </header>
      <p className="soul-boundary-notice">写玄武是谁、你是谁、你在意什么。对话、通知、简报读全文，分拣只读“关于我”和“我在意的”。这里改不了权限、审批、工具和任务状态；回复语言在“偏好”里设置。</p>
      {conflictDraft !== null ? (
        <div className="soul-conflict-notice" role="status">
          <strong>Soul 已被更新</strong>
          <span>编辑器里是最新版本；你的草稿保留在下面。</span>
          <details><summary>查看我的草稿</summary><pre>{conflictDraft}</pre></details>
          <div>
            <button className="btn btn-secondary" onClick={() => { setDraft(conflictDraft); setConflictDraft(null); }} type="button">恢复我的草稿</button>
            <button className="btn btn-secondary" onClick={() => setConflictDraft(null)} type="button">使用最新版本</button>
          </div>
        </div>
      ) : null}
      <div className="soul-editor-grid">
        <label className="soul-pane">
          <span className="soul-pane__head"><span className="ds-mono-label">SOUL.MD</span><span className={tooLong ? 'soul-count soul-count--over' : 'soul-count'}>{chars} / {SOUL_MAX_CHARS}</span></span>
          <textarea aria-label="Soul 原文" className="form-control soul-editor" onChange={event => setDraft(event.target.value)} spellCheck={false} value={draft} />
        </label>
        <div className="soul-pane">
          <span className="soul-pane__head"><span className="ds-mono-label">玄武读取的内容</span><span className="soul-count">{dirty ? '草稿预览 · 保存后生效' : '当前生效'}</span></span>
          {preview.compiled
            ? <pre className="soul-preview">{preview.compiled}</pre>
            : <p className="soul-empty">编译后为空：对话、通知、简报不会注入 Soul。</p>}
        </div>
      </div>
      <section className="soul-pane">
        <span className="soul-pane__head"><span className="ds-mono-label">TRIAGE</span><span className="soul-count">分拣只读这两节，最多 800 字</span></span>
        {preview.sections.filter(section => !section.found).map(section => (
          <p className="soul-warning" key={section.title}>没有找到二级标题“{section.title}”，分拣读不到这一节；标题需要写成“## {section.title}”。</p>
        ))}
        {preview.triage
          ? <pre className="soul-preview soul-preview--compact">{preview.triage}</pre>
          : <p className="soul-empty">这两节还没有内容，分拣不会读到 Soul。</p>}
      </section>
      <div className="soul-save-row">
        <span>{tooLong ? `超过 ${SOUL_MAX_CHARS} 字，挑要紧的写` : dirty ? '有未保存的修改' : '已保存'}</span>
        <button className="btn btn-secondary" disabled={!dirty || saving} onClick={() => setDraft(saved.content)} type="button"><RotateCcw size={14} />放弃修改</button>
        <button className="btn btn-secondary" disabled={saved.is_default} onClick={exportMarkdown} type="button"><Download size={14} />导出</button>
        <button className="btn btn-secondary" disabled={saving || !dirty || tooLong} type="submit"><Save size={14} />{saving ? '保存中…' : '保存 Soul'}</button>
      </div>
      <SoulHistory currentRevision={saved.revision} disabled={saving || dirty} key={historyKey} onRevert={revert} />
    </form>
  );
}
