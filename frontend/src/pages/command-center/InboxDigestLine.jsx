import { useEffect, useState } from 'react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { message } from '../../store/toastStore.js';
import { closedLine, digestSentence, handledLine } from './engineeringCardModel.js';
import { tx } from '../../i18n/tx.js';

// 待我处理顶部：Pi 的一句汇报 +"我替你处理了"折叠行（docs/design/personal-agent-experience.md 5.1）。
// refreshKey 变化（处理了一张卡、刷新）时重读。
export default function InboxDigestLine({ needsYou, refreshKey }) {
  const [digest, setDigest] = useState(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    inboxItemsApi.digest().then(data => { if (alive) setDigest(data?.digest || null); }).catch(() => {});
    return () => { alive = false; };
  }, [refreshKey, reload]);
  const undo = async record => {
    try {
      await inboxItemsApi.undoClosed(record.undo_id);
      message.success(tx('s.command-center.InboxDigestLine.1'));
      setReload(value => value + 1);
    } catch (error) {
      message.error(error.message || tx('s.command-center.InboxDigestLine.2'));
    }
  };
  if (!digest || needsYou === null || needsYou === undefined) return null;
  const handled = handledLine(digest);
  return (
    <div className="inbox-digest">
      <p className="inbox-digest-sentence">{digestSentence(digest, needsYou)}</p>
      {handled ? (
        <details className="inbox-digest-handled">
          <summary><span className="ds-mono-label">{tx('s.command-center.InboxDigestLine.3')}</span>{handled}</summary>
          {(digest.closed || []).map(record => (
            <p className="inbox-digest-closed" key={record.undo_id}>{tx('s.command-center.InboxDigestLine.4')}{closedLine(record)} <button className="messages-link" onClick={() => undo(record)} type="button">{tx('s.command-center.InboxDigestLine.5')}</button>
            </p>
          ))}
        </details>
      ) : null}
    </div>
  );
}
