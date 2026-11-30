import { useId, useState } from 'react';
import { Check, ChevronDown, CircleAlert, Loader2, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '../i18n/context.js';
import './PiChatActivity.css';
import { activitySummary } from './piChatActivitySummary.js';

/**
 * 玄武这一回合在做什么（spec 5.8「会话执行过程」）：一条透明底、细线分隔的摘要，只有一个 spinner；
 * 调用过的工具默认折叠，展开后逐行列出名字、参数摘要和结果，新事件不改变用户的展开选择。
 */
export function PiChatActivity({ running = false, text = '', tools = [] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const list = Array.isArray(tools) ? tools : [];
  if (!running && list.length === 0) return null;
  const summary = activitySummary({ list, running, t, text });
  const canExpand = list.length > 0;
  const Icon = running ? Loader2 : SlidersHorizontal;
  return (
    <div className="pi-chat-activity">
      <button
        type="button"
        className={`pi-chat-activity-summary ${open ? 'open' : ''}`}
        data-tone={running ? 'running' : 'idle'}
        disabled={!canExpand}
        aria-expanded={canExpand ? open : undefined}
        aria-controls={canExpand && open ? detailsId : undefined}
        onClick={() => canExpand && setOpen((value) => !value)}
      >
        <span className="pi-chat-activity-icon" aria-hidden="true">
          <Icon size={13} className={running ? 'spin-animation' : ''} />
        </span>
        <span className="pi-chat-activity-text" role={running ? 'status' : undefined}>{summary}</span>
        {canExpand && (
          <span className="pi-chat-activity-toggle">
            {t('chat.activity.details')}
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        )}
      </button>
      {open && canExpand && (
        <ol id={detailsId} className="pi-chat-activity-list">
          {list.map((tool) => (
            <li key={tool.id} className="pi-chat-activity-row" data-state={tool.state}>
              <span className="pi-chat-activity-state" aria-hidden="true">
                {tool.state === 'running' ? <Loader2 size={13} className="spin-animation" />
                  : tool.state === 'error' ? <CircleAlert size={13} /> : <Check size={13} />}
              </span>
              <code className="pi-chat-activity-name">{tool.name}</code>
              {tool.label && <span className="pi-chat-activity-label" title={tool.label}>{tool.label}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
