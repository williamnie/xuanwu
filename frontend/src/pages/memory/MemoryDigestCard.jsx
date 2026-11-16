import { useEffect, useState } from 'react';
import { piMemoryApi } from '../../api/piMemoryClient.js';

export function MemoryDigestCard({ refreshKey }) {
  const [digest, setDigest] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    piMemoryApi.digestCard().then(value => {
      if (active) { setDigest(value); setError(''); }
    }).catch(err => {
      if (active) setError(err.message || '读取小抄失败');
    });
    return () => { active = false; };
  }, [refreshKey]);
  return <MemoryDigestContent digest={digest} error={error} />;
}

export function MemoryDigestContent({ digest, error }) {
  return (
    <section className="pi-memory-import" aria-label="玄武的小抄">
      <div className="pi-memory-card__head">
        <strong className="pi-memory-card__text">玄武的小抄</strong>
        {digest?.generated_at ? <time className="pi-memory-label" dateTime={digest.generated_at}>生成于 {new Date(digest.generated_at).toLocaleString()}</time> : null}
      </div>
      <p className="pi-memory-panel__description">这是玄武每回合都看的</p>
      {error ? <p className="pi-memory-error" role="alert">{error}</p> : null}
      <p className="pi-memory-card__text">{digest?.content || (error ? '小抄暂时无法读取' : '正在读取小抄…')}</p>
    </section>
  );
}
