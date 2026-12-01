import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { contactApi } from '../../api/contact.js';
import { eventsApi } from '../../api/events.js';
import { message } from '../../store/toastStore.js';
import { BRIEF_KIND_LABELS, briefAgeDays, briefGeneratedMessage, briefMeta } from '../contact/contactScheduleModel.js';
import './BriefCard.css';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import { tx } from '../../i18n/tx.js';

// TD-6 / TD-5 F10：待我处理顶部的简报卡片（5.8.1 Request card 样式），展示最近一份简报，
// 正文默认折叠显示前 4 行；"手动生成"统一 secondary。点"已读"后收成一行，下一份简报出来再完整显示。
export default function BriefCard() {
  const [brief, setBrief] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [expandedKey, setExpandedKey] = useState('');
  const [generating, setGenerating] = useState(false);
  const [marking, setMarking] = useState(false);
  const requestRef = useRef(null);
  // 展开选择属于这一份简报的当前已读状态；跨端标记已读时自动收起。
  const briefKey = brief ? `${brief.id}:${brief.read_at}` : '';
  const expanded = Boolean(briefKey && expandedKey === briefKey);
  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    try {
      const data = await contactApi.listBriefs(1, { signal: controller.signal });
      if (!controller.signal.aborted) setBrief(Array.isArray(data?.briefs) ? data.briefs[0] || null : null);
    } catch {
      // 后台刷新失败保留上次的简报，重连或下一轮刷新时恢复。
    } finally {
      if (!controller.signal.aborted) setLoaded(true);
      if (requestRef.current === controller) requestRef.current = null;
    }
  }, []);
  useEffect(() => {
    void load();
    const unsubscribe = eventsApi.subscribeToEvents(event => {
      if (event?.type === 'app.feed_changed') void load();
    }, undefined, load);
    const refreshVisible = () => { if (document.visibilityState === 'visible') void load(); };
    const interval = window.setInterval(refreshVisible, 30_000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      unsubscribe();
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
      requestRef.current?.abort();
    };
  }, [load]);
  const generate = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const data = await contactApi.createBrief();
      await load();
      if (data?.brief) setExpandedKey(`${data.brief.id}:${data.brief.read_at}`);
      message.success(briefGeneratedMessage(data?.brief));
    } catch (error) {
      message.error(error.message || tx('s.command-center.BriefCard.1'));
    } finally {
      setGenerating(false);
    }
  };
  const markRead = async () => {
    if (!brief || marking) return;
    setMarking(true);
    try {
      const data = await contactApi.markBriefRead(brief.id);
      requestRef.current?.abort();
      setBrief(current => current?.id === brief.id ? data?.brief || { ...brief, read_at: new Date().toISOString() } : current);
      setExpandedKey(current => current === briefKey ? '' : current);
      void load();
    } catch (error) {
      message.error(error.message || tx('s.command-center.BriefCard.2'));
    } finally {
      setMarking(false);
    }
  };
  if (!loaded) return null;
  const title = brief ? `${BRIEF_KIND_LABELS[brief.kind] || tx('s.command-center.BriefCard.3')} · ${formatTime(brief.created_at)}` : tx('s.command-center.BriefCard.4');
  const days = briefAgeDays(brief?.created_at);
  const age = days ? tx('s.command-center.BriefCard.5', { days }) : '';
  if (brief?.read_at && !expanded) {
    return (
      <div className="brief-card-read">
        <span className="ds-mono-label">{age ? tx('s.command-center.BriefCard.6', { age }) : tx('s.command-center.BriefCard.7')}</span>
        <span className="brief-card-read-title">{title}</span>
        <button aria-expanded={false} className="brief-card-toggle" onClick={() => setExpandedKey(briefKey)} type="button">{tx('s.command-center.BriefCard.8')}</button>
      </div>
    );
  }
  return (
    <article className="ds-request-card brief-card" data-tone={days ? 'warning' : 'idle'}>
      <span className="dot" />
      <div className="brief-card-content">
        <div className="kind">{age || tx('s.command-center.BriefCard.3')}</div>
        <div className="title">{title}</div>
        {brief ? <>
          <div className={expanded ? 'detail brief-card-body' : 'detail brief-card-body is-collapsed'}>{brief.body}</div>
          <div className="brief-card-meta">
            <span>{briefMeta(brief)}</span>
            <button aria-expanded={expanded} className="brief-card-toggle" onClick={() => setExpandedKey(expanded ? '' : briefKey)} type="button">{expanded ? tx('s.command-center.BriefCard.9') : tx('s.command-center.BriefCard.10')}</button>
          </div>
        </> : <div className="detail">{tx('s.command-center.BriefCard.11')}</div>}
      </div>
      <div className="actions">
        {brief && !brief.read_at ? (
          <button className="btn btn-secondary" disabled={marking} onClick={markRead} type="button">
            <Check size={14} />{marking ? tx('s.command-center.BriefCard.12') : tx('s.command-center.BriefCard.13')}
          </button>
        ) : null}
        <button className="btn btn-secondary" disabled={generating} onClick={generate} type="button">
          <RefreshCw className={generating ? 'is-spinning' : ''} size={14} />{generating ? tx('s.command-center.BriefCard.14') : tx('s.command-center.BriefCard.15')}
        </button>
      </div>
    </article>
  );
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}
