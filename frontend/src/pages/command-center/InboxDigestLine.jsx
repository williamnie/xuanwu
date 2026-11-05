import { useEffect, useState } from 'react';
import { inboxItemsApi } from '../../api/inboxItems.js';
import { digestSentence, handledLine } from './engineeringCardModel.js';

// 待我处理顶部：Pi 的一句汇报 +"我替你处理了"折叠行（docs/design/personal-agent-experience.md 5.1）。
// refreshKey 变化（处理了一张卡、刷新）时重读。
export default function InboxDigestLine({ needsYou, refreshKey }) {
  const [digest, setDigest] = useState(null);
  useEffect(() => {
    let alive = true;
    inboxItemsApi.digest().then(data => { if (alive) setDigest(data?.digest || null); }).catch(() => {});
    return () => { alive = false; };
  }, [refreshKey]);
  if (!digest || needsYou === null || needsYou === undefined) return null;
  const handled = handledLine(digest);
  return (
    <div className="inbox-digest">
      <p className="inbox-digest-sentence">{digestSentence(digest, needsYou)}</p>
      {handled ? (
        <details className="inbox-digest-handled">
          <summary><span className="ds-mono-label">我替你处理了</span>{handled}</summary>
        </details>
      ) : null}
    </div>
  );
}
