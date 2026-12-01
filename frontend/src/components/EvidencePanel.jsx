import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Download,
  FileCheck2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { evidenceApi } from '../api/evidence.js';
import {
  decisiveEvidence,
  decisiveEvidenceText,
  evidenceScopeLabel,
  evidenceStatusMeta,
  mergeEvidencePages,
} from './evidencePresentation.js';
import './EvidencePanel.css';
import { withAppTimeZone } from '../utils/appTime.js';
import { tx } from '../i18n/tx.js';

const PAGE_SIZE = 5;

export default function EvidencePanel({
  className = '',
  compact = false,
  issueId = '',
  runId = '',
  sessionRef = '',
  title = tx('s.components.EvidencePanel.1'),
  workId = '',
}) {
  const filters = useMemo(() => ({ issueId, limit: PAGE_SIZE, runId, sessionRef, workId }), [issueId, runId, sessionRef, workId]);
  const [items, setItems] = useState([]);
  const [compatibility, setCompatibility] = useState(null);
  const [verificationGap, setVerificationGap] = useState(null);
  const [nextCursor, setNextCursor] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [downloadError, setDownloadError] = useState('');

  const load = useCallback(async ({ cursor = '', append = false } = {}) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const response = await evidenceApi.listEvidence({ ...filters, cursor });
      setItems(current => append ? mergeEvidencePages(current, response?.items || []) : response?.items || []);
      setCompatibility(response?.compatibility || null);
      setVerificationGap(response?.verification_gap || null);
      setNextCursor(response?.next_cursor || '');
      setError('');
    } catch (loadError) {
      setError(loadError.message || tx('s.components.EvidencePanel.2'));
    } finally {
      if (append) setLoadingMore(false);
      else setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    setItems([]);
    setSelectedId('');
    setDetail(null);
    load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError('');
      return undefined;
    }
    let active = true;
    setDetailLoading(true);
    setDetailError('');
    evidenceApi.getEvidence(selectedId)
      .then(response => {
        if (active) setDetail(response);
      })
      .catch(detailLoadError => {
        if (active) setDetailError(detailLoadError.message || tx('s.components.EvidencePanel.3'));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => { active = false; };
  }, [selectedId]);

  const decisive = decisiveEvidence(items);

  const downloadArtifact = async (artifact, index) => {
    if (!selectedId || !artifact.downloadable) return;
    setDownloadError('');
    try {
      const result = await evidenceApi.downloadArtifact(selectedId, index);
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (artifactError) {
      setDownloadError(artifactError.message || tx('s.components.EvidencePanel.4'));
    }
  };

  return (
    <section className={`evidence-panel ${compact ? 'compact' : ''} ${className}`.trim()}>
      <header className="evidence-panel-header">
        <div>
          <span className="evidence-panel-eyebrow"><ShieldCheck size={13} /> System-verifiable</span>
          <h3>{title}</h3>
          <p>{loading && items.length === 0 ? tx('s.components.EvidencePanel.5') : decisiveEvidenceText(decisive)}</p>
        </div>
        <button aria-label={tx('s.components.EvidencePanel.6')} className="evidence-refresh" disabled={loading} onClick={() => load()} type="button">
          <RefreshCw className={loading ? 'is-spinning' : ''} size={14} />
        </button>
      </header>

      {error ? (
        <div className="evidence-state error" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
          <button onClick={() => load()} type="button">{tx('s.components.EvidencePanel.7')}</button>
        </div>
      ) : !loading && items.length === 0 ? (
        <div className="evidence-state empty">
          <FileCheck2 size={16} />
          <div>
            <strong>{verificationGapTitle(verificationGap?.reason)}</strong>
            <span>{verificationGap?.detail || tx('s.components.EvidencePanel.8')}</span>
          </div>
        </div>
      ) : (
        <div className="evidence-list" aria-busy={loading}>
          {items.map(item => (
            <EvidenceRow
              active={selectedId === item.id}
              item={item}
              key={item.id}
              onOpen={() => setSelectedId(current => current === item.id ? '' : item.id)}
            />
          ))}
          {nextCursor ? (
            <button className="evidence-load-more" disabled={loadingMore} onClick={() => load({ cursor: nextCursor, append: true })} type="button">
              {loadingMore ? tx('s.components.EvidencePanel.9') : tx('s.components.EvidencePanel.10')}
            </button>
          ) : null}
        </div>
      )}

      {!loading && items.length > 0 && verificationGap?.reason && verificationGap.reason !== 'none' ? (
        <div className="evidence-state warning" role="status">
          <AlertTriangle size={16} />
          <div><strong>{verificationGapTitle(verificationGap.reason)}</strong><span>{verificationGap.detail}</span></div>
        </div>
      ) : null}

      {selectedId ? (
        <EvidenceDetail
          detail={detail}
          downloadError={downloadError}
          error={detailError}
          loading={detailLoading}
          onDownload={downloadArtifact}
        />
      ) : null}

      {compatibility?.fallback_applied ? (
        <div className="evidence-compatibility">{tx('s.components.EvidencePanel.11')}{(compatibility.fallback_sources || []).join(', ')}{tx('s.components.EvidencePanel.12')}</div>
      ) : null}
    </section>
  );
}

function verificationGapTitle(reason) {
  return {
    failed: tx('s.components.EvidencePanel.13'),
    not_captured: tx('s.components.EvidencePanel.14'),
    not_executed: tx('s.components.EvidencePanel.15'),
    run_mismatch: tx('s.components.EvidencePanel.16'),
    stale: tx('s.components.EvidencePanel.17'),
  }[reason] || tx('s.components.EvidencePanel.18');
}

function EvidenceRow({ active, item, onOpen }) {
  const status = evidenceStatusMeta(item.status);
  return (
    <button className={`evidence-row ${active ? 'active' : ''}`} onClick={onOpen} type="button">
      <span className={`evidence-status ${status.tone}`}>{status.label}</span>
      <span className="evidence-row-main">
        <strong>{item.decisive_summary || tx('s.components.EvidencePanel.19')}</strong>
        <small>{evidenceScopeLabel(item)} · {formatTimestamp(item.completed_at || item.observed_at)}</small>
      </span>
      {item.artifact_count ? <span className="evidence-artifact-count">{item.artifact_count} artifacts</span> : null}
      <ChevronRight className={active ? 'expanded' : ''} size={15} />
    </button>
  );
}

function EvidenceDetail({ detail, downloadError, error, loading, onDownload }) {
  if (loading) return <div className="evidence-detail-state">{tx('s.components.EvidencePanel.20')}</div>;
  if (error) return <div className="evidence-detail-state error" role="alert">{error}</div>;
  if (!detail?.evidence) return null;
  const evidence = detail.evidence;
  return (
    <div className="evidence-detail">
      <div className="evidence-decisive-output">
        <span>{tx('s.components.EvidencePanel.21')}</span>
        <strong>{evidence.decisive_output?.summary}</strong>
        {evidence.decisive_output?.excerpt ? <pre>{evidence.decisive_output.excerpt}</pre> : null}
      </div>
      {detail.artifacts?.length ? (
        <div className="evidence-artifacts">
          <span>Artifacts</span>
          {detail.artifacts.map((artifact, index) => (
            <button disabled={!artifact.downloadable} key={`${artifact.ref}-${index}`} onClick={() => onDownload(artifact, index)} type="button">
              <Download size={13} /> {artifact.label || artifact.kind || `Artifact ${index + 1}`}
              {!artifact.downloadable ? ` · ${artifact.unavailable_reason || 'unavailable'}` : ''}
            </button>
          ))}
          {downloadError ? <small className="evidence-download-error" role="alert">{downloadError}</small> : null}
        </div>
      ) : null}
      <details className="evidence-raw-details">
        <summary>Raw / advanced</summary>
        <pre>{JSON.stringify({ evidence, storage_source: detail.storage_source }, null, 2)}</pre>
      </details>
    </div>
  );
}

function formatTimestamp(value) {
  if (!value) return tx('s.components.EvidencePanel.22');
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', withAppTimeZone({ hour12: false }));
}
