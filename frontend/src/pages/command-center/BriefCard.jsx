import { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw } from 'lucide-react';
import { contactApi } from '../../api/contact.js';
import { message } from '../../store/toastStore.js';
import { BRIEF_KIND_LABELS, briefAgeDays, briefMeta } from '../contact/contactScheduleModel.js';
import BriefMemories from './BriefMemories.jsx';
import './BriefCard.css';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';

// TD-6 / TD-5 F10：待我处理顶部的简报卡片（5.8.1 Request card 样式），展示最近一份简报，
// 正文默认折叠显示前 4 行；"手动生成"统一 secondary。点"已读"后收成一行，下一份简报出来再完整显示。
export default function BriefCard() {
  const [brief, setBrief] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [marking, setMarking] = useState(false);
  const load = useCallback(async () => {
    try {
      const data = await contactApi.listBriefs(1);
      setBrief(Array.isArray(data?.briefs) ? data.briefs[0] || null : null);
    } catch {
      setBrief(null);
    } finally {
      setLoaded(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const generate = async () => {
    if (generating) return;
    setGenerating(true);
    try {
      const data = await contactApi.createBrief();
      setBrief(data?.brief || null);
      setExpanded(true);
      message.success(data?.brief?.delivery_status === 'sent' ? '简报已生成并发到联系我' : '简报已生成');
    } catch (error) {
      message.error(error.message || '生成简报失败');
    } finally {
      setGenerating(false);
    }
  };
  const markRead = async () => {
    if (!brief || marking) return;
    setMarking(true);
    try {
      const data = await contactApi.markBriefRead(brief.id);
      setBrief(data?.brief || { ...brief, read_at: new Date().toISOString() });
      setExpanded(false);
    } catch (error) {
      message.error(error.message || '标记已读失败');
    } finally {
      setMarking(false);
    }
  };
  if (!loaded) return null;
  const title = brief ? `${BRIEF_KIND_LABELS[brief.kind] || '简报'} · ${formatTime(brief.created_at)}` : '还没有简报';
  const days = briefAgeDays(brief?.created_at);
  const age = days ? `历史简报 · ${days} 天前生成` : '';
  if (brief?.read_at && !expanded) {
    return (
      <div className="brief-card-read">
        <span className="ds-mono-label">{age ? `已读 · ${age}` : '已读简报'}</span>
        <span className="brief-card-read-title">{title}</span>
        <button aria-expanded={false} className="brief-card-toggle" onClick={() => setExpanded(true)} type="button">展开</button>
      </div>
    );
  }
  return (
    <article className="ds-request-card brief-card" data-tone={days ? 'warning' : 'idle'}>
      <span className="dot" />
      <div className="brief-card-content">
        <div className="kind">{age || '简报'}</div>
        <div className="title">{title}</div>
        {brief ? <>
          <div className={expanded ? 'detail brief-card-body' : 'detail brief-card-body is-collapsed'}>{brief.body}</div>
          <BriefMemories items={brief.facts?.memory?.recent || []} />
          <div className="brief-card-meta">
            <span>{briefMeta(brief)}</span>
            <button aria-expanded={expanded} className="brief-card-toggle" onClick={() => setExpanded(value => !value)} type="button">{expanded ? '收起' : '展开全文'}</button>
          </div>
        </> : <div className="detail">设置联系我渠道和作息后，工作日按点生成早晚报；也可以现在手动生成一份。</div>}
      </div>
      <div className="actions">
        {brief && !brief.read_at ? (
          <button className="btn btn-secondary" disabled={marking} onClick={markRead} type="button">
            <Check size={14} />{marking ? '处理中…' : '已读'}
          </button>
        ) : null}
        <button className="btn btn-secondary" disabled={generating} onClick={generate} type="button">
          <RefreshCw className={generating ? 'is-spinning' : ''} size={14} />{generating ? '生成中…' : '手动生成'}
        </button>
      </div>
    </article>
  );
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || '') : date.toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));
}
