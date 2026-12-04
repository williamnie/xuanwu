import { useCallback, useEffect, useState } from 'react';
import { Check, History, LoaderCircle, RefreshCw, ShieldOff, Sparkles, Trash2 } from 'lucide-react';
import { skillCandidatesApi } from '../../api/skillCandidates.js';
import { message } from '../../store/toastStore.js';
import { getAppLocale, withAppTimeZone } from '../../utils/appTime.js';
import {
  candidateOriginLabel, candidateStatusLabel, commandLabel, DISCOVERY_INTERVALS, groupCandidates, lastRunLabel, ruleLevelLabel, ruleScopeLabel, triggerLabel,
} from './businessSkillsModel.js';
import { SkillCandidateReviseButton, SkillCandidateReviseForm, SkillCandidateRevisionNote } from './SkillCandidateRevise.jsx';
import '../command-center/TaskRequestsSection.css';
import './BusinessSkillsPanel.css';
import { tx } from '../../i18n/tx.js';

const formatTime = value => new Date(value).toLocaleString(getAppLocale(), withAppTimeZone({ hour12: false }));

/** ADR-XW-0101：业务技能——玄武总结的候选、已授权的技能与各处的放权等级、每隔几天总结一次。 */
export default function BusinessSkillsPanel() {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], skills: [], settings: null });
  const [busy, setBusy] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState('');
  const [revisingId, setRevisingId] = useState('');

  const load = useCallback(async () => {
    try {
      const [candidates, skills, settings] = await Promise.all([skillCandidatesApi.list(), skillCandidatesApi.businessSkills(), skillCandidatesApi.settings()]);
      setState({ loading: false, error: '', candidates: candidates?.candidates || [], skills: skills?.skills || [], settings });
    } catch (error) {
      setState(previous => ({ ...previous, loading: false, error: error?.message || tx('s.skills.BusinessSkillsPanel.1') }));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  // 有候选正在后台改写时，每 3 秒刷新一次，改完就能看到新内容。
  const revising = state.candidates.some(item => item.revision?.status === 'revising');
  useEffect(() => {
    if (!revising) return undefined;
    const timer = window.setInterval(load, 3000);
    return () => window.clearInterval(timer);
  }, [load, revising]);

  const act = async (id, run, success) => {
    if (busy) return;
    setBusy(id);
    try {
      const result = await run();
      const failed = (result?.executions || []).find(item => item?.execution_status === 'failed');
      if (failed) message.error(failed.error || tx('s.skills.BusinessSkillsPanel.2'));
      else if (success) message.success(typeof success === 'function' ? success(result) : success);
    } catch (error) {
      message.error(error?.message || tx('s.skills.BusinessSkillsPanel.3'));
    } finally {
      setBusy(''); setConfirmRevoke(''); load();
    }
  };

  const groups = groupCandidates(state.candidates);
  const settings = state.settings;
  return (
    <section className="skill-library business-skills" aria-busy={state.loading}>
      <div className="skill-library-heading">
        <div>
          <span className="ds-mono-label">03 · BUSINESS · {state.loading ? '…' : state.skills.length}</span>
          <h2><Sparkles aria-hidden="true" size={16} /> {tx('s.skills.BusinessSkillsPanel.4')}</h2>
          <p>{tx('s.skills.BusinessSkillsPanel.5')}</p>
        </div>
        <button className="btn btn-secondary" disabled={state.loading} onClick={load} type="button"><RefreshCw size={14} />{tx('s.skills.BusinessSkillsPanel.6')}</button>
      </div>
      {state.error ? <p className="skill-library-error" role="alert">{state.error}</p> : null}
      {settings ? (
        <div className="skill-library-actions business-skills-settings">
          <label className="skill-library-checkbox">
            <input checked={settings.enabled} disabled={Boolean(busy)} onChange={event => act('settings', () => skillCandidatesApi.saveSettings({ enabled: event.target.checked }), event.target.checked ? tx('s.skills.BusinessSkillsPanel.7') : tx('s.skills.BusinessSkillsPanel.8'))} type="checkbox" />{tx('s.skills.BusinessSkillsPanel.9')}</label>
          <label className="business-skills-interval">
            <span className="ds-mono-label">EVERY</span>
            <select disabled={Boolean(busy) || !settings.enabled} onChange={event => act('settings', () => skillCandidatesApi.saveSettings({ interval_days: Number(event.target.value) }), tx('s.skills.BusinessSkillsPanel.10'))} value={settings.interval_days}>
              {DISCOVERY_INTERVALS.map(days => <option key={days} value={days}>{days} {tx('s.skills.BusinessSkillsPanel.11')}</option>)}
            </select>
          </label>
          <small>{lastRunLabel(settings, formatTime)}</small>
          <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act('discover', skillCandidatesApi.discover, result => result?.status === 'running' ? tx('s.skills.BusinessSkillsPanel.12') : tx('s.skills.BusinessSkillsPanel.13'))} type="button">
            {busy === 'discover' ? <LoaderCircle className="spin-animation" size={14} /> : <Sparkles size={14} />}{tx('s.skills.BusinessSkillsPanel.14')}</button>
        </div>
      ) : null}

      <h3>{tx('s.skills.BusinessSkillsPanel.15')} {groups.pending.length}</h3>
      {groups.pending.length ? groups.pending.map(candidate => (
        <article className="ds-request-card business-skills-candidate" key={candidate.id}>
          <span className="dot" aria-hidden="true" />
          <div className="business-skills-body">
            <div className="kind">{candidateOriginLabel(candidate)} · {formatTime(candidate.created_at)}</div>
            <div className="title">{candidate.skill_id}{tx('s.skills.BusinessSkillsPanel.16')}{candidate.description}</div>
            {candidate.change_summary ? <div className="detail">{candidate.change_summary}</div> : null}
            {(candidate.evidence || []).map((item, index) => <div className="business-skills-meta" key={index}><span className="kind">{item.label}</span><span>{item.text}</span></div>)}
            <details><summary>{tx('s.skills.BusinessSkillsPanel.17')}</summary><pre>{candidate.skill_md}</pre>{candidate.actions_json ? <pre>{candidate.actions_json}</pre> : <small>{tx('s.skills.BusinessSkillsPanel.18')}</small>}</details>
            <SkillCandidateRevisionNote revision={candidate.revision} />
            {revisingId === candidate.id ? <SkillCandidateReviseForm candidateId={candidate.id} onCancel={() => setRevisingId('')} onSubmitted={() => { setRevisingId(''); load(); }} /> : null}
          </div>
          <div className="actions">
            <SkillCandidateReviseButton disabled={Boolean(busy) || candidate.revision?.status === 'revising'} onToggle={() => setRevisingId(current => current === candidate.id ? '' : candidate.id)} open={revisingId === candidate.id} />
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.remove(candidate.proposal_id), tx('s.skills.BusinessSkillsPanel.19'))} type="button"><Trash2 size={14} />{tx('s.skills.BusinessSkillsPanel.20')}</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.keep(candidate.proposal_id), tx('s.skills.BusinessSkillsPanel.21'))} type="button"><Check size={14} />{busy === candidate.id ? tx('s.skills.BusinessSkillsPanel.22') : tx('s.skills.BusinessSkillsPanel.23')}</button>
          </div>
        </article>
      )) : <p className="skill-library-empty">{tx('s.skills.BusinessSkillsPanel.24')}</p>}

      <h3>{tx('s.skills.BusinessSkillsPanel.25')} {state.skills.length}</h3>
      {state.skills.length ? state.skills.map(skill => (
        <article className="business-skills-skill" key={skill.key}>
          <div className="business-skills-body">
            <strong>{skill.id}</strong>
            <p>{skill.trigger?.matches || skill.trigger?.summary}</p>
            {skill.trigger?.auto_when ? <div className="business-skills-meta"><span className="ds-mono-label">AUTO</span><span>{tx('s.skills.BusinessSkillsPanel.autoWhen', { condition: skill.trigger.auto_when })}</span></div> : null}
            <div className="business-skills-meta"><span className="ds-mono-label">WHO</span><span>{triggerLabel(skill.trigger)}</span></div>
            {(skill.commands || []).map(command => <div className="business-skills-meta" key={command.id}><span className="ds-mono-label">RUN</span><code>{commandLabel(command)}</code></div>)}
            {(skill.replies || []).map(reply => <div className="business-skills-meta" key={reply.id}><span className="ds-mono-label">REPLY</span><span>{reply.template}{tx('s.skills.BusinessSkillsPanel.26')}</span></div>)}
            {(skill.rules || []).length ? skill.rules.map(rule => <div className="business-skills-meta" key={rule.id}><span className="ds-mono-label">LEVEL</span><span>{ruleScopeLabel(rule)}{tx('s.skills.BusinessSkillsPanel.16')}{ruleLevelLabel(rule)} {tx('s.skills.BusinessSkillsPanel.27')} {rule.approved_count} {tx('s.skills.BusinessSkillsPanel.28')} {rule.auto_runs} {tx('s.skills.BusinessSkillsPanel.29')}</span></div>)
              : <div className="business-skills-meta"><span className="ds-mono-label">LEVEL</span><span>{tx('s.skills.BusinessSkillsPanel.30')}</span></div>}
          </div>
          <div className="skill-library-actions">
            {confirmRevoke === skill.key ? <>
              <small>{tx('s.skills.BusinessSkillsPanel.31')}</small>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirmRevoke('')} type="button">{tx('s.skills.BusinessSkillsPanel.32')}</button>
              <button className="btn btn-secondary btn-danger" disabled={Boolean(busy)} onClick={() => act(skill.key, () => skillCandidatesApi.revoke(skill.key), tx('s.skills.BusinessSkillsPanel.33'))} type="button"><ShieldOff size={14} />{tx('s.skills.BusinessSkillsPanel.34')}</button>
            </> : <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirmRevoke(skill.key)} type="button"><ShieldOff size={14} />{tx('s.skills.BusinessSkillsPanel.35')}</button>}
          </div>
        </article>
      )) : <p className="skill-library-empty">{tx('s.skills.BusinessSkillsPanel.36')}</p>}

      {groups.closed.length ? (
        <details className="business-skills-closed">
          <summary>{tx('s.skills.BusinessSkillsPanel.37')} {groups.closed.length}</summary>
          {groups.closed.map(candidate => (
            <div className="business-skills-meta" key={candidate.id}>
              <span className="ds-mono-label">{candidateStatusLabel(candidate)}</span>
              <span>{candidate.skill_id}{tx('s.skills.BusinessSkillsPanel.16')}{candidate.description}</span>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.restore(candidate.id), tx('s.skills.BusinessSkillsPanel.38'))} type="button"><History size={14} />{tx('s.skills.BusinessSkillsPanel.39')}</button>
            </div>
          ))}
        </details>
      ) : null}
    </section>
  );
}
