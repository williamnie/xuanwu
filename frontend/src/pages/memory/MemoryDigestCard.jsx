import { useEffect, useState } from 'react';
import { piMemoryApi } from '../../api/piMemoryClient.js';
import { tx } from '../../i18n/tx.js';

export function MemoryDigestCard({ refreshKey }) {
  const [digest, setDigest] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    piMemoryApi.digestCard().then(value => {
      if (active) { setDigest(value); setError(''); }
    }).catch(err => {
      if (active) setError(err.message || tx('s.memory.MemoryDigestCard.1'));
    });
    return () => { active = false; };
  }, [refreshKey]);
  return <MemoryDigestContent digest={digest} error={error} />;
}

export function MemoryDigestContent({ digest, error }) {
  return (
    <section className="pi-memory-import" aria-label={tx('s.memory.MemoryDigestCard.2')}>
      <div className="pi-memory-card__head">
        <strong className="pi-memory-card__text">{tx('s.memory.MemoryDigestCard.2')}</strong>
        {digest?.generated_at ? <time className="pi-memory-label" dateTime={digest.generated_at}>{tx('s.memory.MemoryDigestCard.3')} {new Date(digest.generated_at).toLocaleString()}</time> : null}
      </div>
      <p className="pi-memory-panel__description">{tx('s.memory.MemoryDigestCard.4')}</p>
      {error ? <p className="pi-memory-error" role="alert">{error}</p> : null}
      <p className="pi-memory-card__text">{digest?.content || (error ? tx('s.memory.MemoryDigestCard.5') : tx('s.memory.MemoryDigestCard.6'))}</p>
    </section>
  );
}
