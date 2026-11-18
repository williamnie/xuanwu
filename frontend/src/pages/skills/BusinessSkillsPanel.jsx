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
      setState(previous => ({ ...previous, loading: false, error: error?.message || '读取业务技能失败' }));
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
      if (failed) message.error(failed.error || '没有成功');
      else if (success) message.success(typeof success === 'function' ? success(result) : success);
    } catch (error) {
      message.error(error?.message || '暂时无法处理，请重试');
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
          <h2><Sparkles aria-hidden="true" size={16} /> 业务技能</h2>
          <p>玄武把你反复处理的事总结成技能。留下后，分拣遇到同类请求会按技能出卡；连续批准 3 次后会问你要不要以后直接办。回复永远只出草稿。</p>
        </div>
        <button className="btn btn-secondary" disabled={state.loading} onClick={load} type="button"><RefreshCw size={14} />刷新</button>
      </div>
      {state.error ? <p className="skill-library-error" role="alert">{state.error}</p> : null}
      {settings ? (
        <div className="skill-library-actions business-skills-settings">
          <label className="skill-library-checkbox">
            <input checked={settings.enabled} disabled={Boolean(busy)} onChange={event => act('settings', () => skillCandidatesApi.saveSettings({ enabled: event.target.checked }), event.target.checked ? '已开启自动总结' : '已关闭自动总结')} type="checkbox" />
            自动总结
          </label>
          <label className="business-skills-interval">
            <span className="ds-mono-label">EVERY</span>
            <select disabled={Boolean(busy) || !settings.enabled} onChange={event => act('settings', () => skillCandidatesApi.saveSettings({ interval_days: Number(event.target.value) }), '已保存')} value={settings.interval_days}>
              {DISCOVERY_INTERVALS.map(days => <option key={days} value={days}>{days} 天一次</option>)}
            </select>
          </label>
          <small>{lastRunLabel(settings, formatTime)}</small>
          <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act('discover', skillCandidatesApi.discover, result => result?.status === 'running' ? '正在总结，稍后刷新看候选' : '开始总结了，通常一两分钟后候选会出现在这里')} type="button">
            {busy === 'discover' ? <LoaderCircle className="spin-animation" size={14} /> : <Sparkles size={14} />}立即总结
          </button>
        </div>
      ) : null}

      <h3>待你决定 · {groups.pending.length}</h3>
      {groups.pending.length ? groups.pending.map(candidate => (
        <article className="ds-request-card business-skills-candidate" key={candidate.id}>
          <span className="dot" aria-hidden="true" />
          <div className="business-skills-body">
            <div className="kind">{candidateOriginLabel(candidate)} · {formatTime(candidate.created_at)}</div>
            <div className="title">{candidate.skill_id}：{candidate.description}</div>
            {candidate.change_summary ? <div className="detail">{candidate.change_summary}</div> : null}
            {(candidate.evidence || []).map((item, index) => <div className="business-skills-meta" key={index}><span className="kind">{item.label}</span><span>{item.text}</span></div>)}
            <details><summary>查看技能内容</summary><pre>{candidate.skill_md}</pre>{candidate.actions_json ? <pre>{candidate.actions_json}</pre> : <small>说明型技能，不自动执行</small>}</details>
            <SkillCandidateRevisionNote revision={candidate.revision} />
            {revisingId === candidate.id ? <SkillCandidateReviseForm candidateId={candidate.id} onCancel={() => setRevisingId('')} onSubmitted={() => { setRevisingId(''); load(); }} /> : null}
          </div>
          <div className="actions">
            <SkillCandidateReviseButton disabled={Boolean(busy) || candidate.revision?.status === 'revising'} onToggle={() => setRevisingId(current => current === candidate.id ? '' : candidate.id)} open={revisingId === candidate.id} />
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.remove(candidate.proposal_id), '已删除这个候选')} type="button"><Trash2 size={14} />删除</button>
            <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.keep(candidate.proposal_id), '已留下，技能生效了')} type="button"><Check size={14} />{busy === candidate.id ? '处理中…' : '留下'}</button>
          </div>
        </article>
      )) : <p className="skill-library-empty">没有待决定的候选。玄武每隔几天会看一次你反复处理的事，也可以在对话里直接说「把这件事总结成技能」。</p>}

      <h3>在用的业务技能 · {state.skills.length}</h3>
      {state.skills.length ? state.skills.map(skill => (
        <article className="business-skills-skill" key={skill.key}>
          <div className="business-skills-body">
            <strong>{skill.id}</strong>
            <p>{skill.trigger?.summary}</p>
            <div className="business-skills-meta"><span className="ds-mono-label">WHO</span><span>{triggerLabel(skill.trigger)}</span></div>
            {(skill.commands || []).map(command => <div className="business-skills-meta" key={command.id}><span className="ds-mono-label">RUN</span><code>{commandLabel(command)}</code></div>)}
            {(skill.replies || []).map(reply => <div className="business-skills-meta" key={reply.id}><span className="ds-mono-label">REPLY</span><span>{reply.template}（草稿）</span></div>)}
            {(skill.rules || []).length ? skill.rules.map(rule => <div className="business-skills-meta" key={rule.id}><span className="ds-mono-label">LEVEL</span><span>{ruleScopeLabel(rule)}：{ruleLevelLabel(rule)} · 批准 {rule.approved_count} 次 · 自动办 {rule.auto_runs} 次</span></div>)
              : <div className="business-skills-meta"><span className="ds-mono-label">LEVEL</span><span>还没用过，第一次会问你</span></div>}
          </div>
          <div className="skill-library-actions">
            {confirmRevoke === skill.key ? <>
              <small>撤销后分拣不再按这个技能出卡（技能文件保留在技能库）。</small>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirmRevoke('')} type="button">取消</button>
              <button className="btn btn-secondary btn-danger" disabled={Boolean(busy)} onClick={() => act(skill.key, () => skillCandidatesApi.revoke(skill.key), '已撤销授权')} type="button"><ShieldOff size={14} />确认撤销</button>
            </> : <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => setConfirmRevoke(skill.key)} type="button"><ShieldOff size={14} />撤销授权</button>}
          </div>
        </article>
      )) : <p className="skill-library-empty">还没有留下的业务技能。</p>}

      {groups.closed.length ? (
        <details className="business-skills-closed">
          <summary>已归档或删除 · {groups.closed.length}</summary>
          {groups.closed.map(candidate => (
            <div className="business-skills-meta" key={candidate.id}>
              <span className="ds-mono-label">{candidateStatusLabel(candidate)}</span>
              <span>{candidate.skill_id}：{candidate.description}</span>
              <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => act(candidate.id, () => skillCandidatesApi.restore(candidate.id), '已找回，候选卡重新出现了')} type="button"><History size={14} />找回</button>
            </div>
          ))}
        </details>
      ) : null}
    </section>
  );
}
