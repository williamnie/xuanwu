import { useState } from 'react';
import { PencilLine } from 'lucide-react';
import { skillCandidatesApi } from '../../api/skillCandidates.js';
import { message } from '../../store/toastStore.js';
import { tx } from '../../i18n/tx.js';

/** ADR-XW-0101：候选技能「改一下」。说一句话交给玄武改，后台改写，改完这张卡更新。 */
/** 打开输入框后由输入框自己的「取消」收起，这里不再重复一个取消。 */
export function SkillCandidateReviseButton({ disabled = false, open, onToggle }) {
  if (open) return null;
  return (
    <button aria-expanded={false} className="btn btn-secondary" disabled={disabled} onClick={onToggle} type="button">
      <PencilLine size={14} />{tx('s.skills.SkillCandidateRevise.1')}</button>
  );
}

export function SkillCandidateReviseForm({ candidateId, onSubmitted, onCancel }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async event => {
    event.preventDefault();
    const instruction = text.trim();
    if (!instruction || busy) return;
    setBusy(true);
    try {
      const result = await skillCandidatesApi.revise(candidateId, instruction);
      message.success(result?.status === 'already_revising' ? tx('s.skills.SkillCandidateRevise.2') : tx('s.skills.SkillCandidateRevise.3'));
      setText('');
      onSubmitted?.();
    } catch (error) {
      message.error(error?.message || tx('s.skills.SkillCandidateRevise.4'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="skill-candidate-revise" onSubmit={submit}>
      <textarea
        aria-label={tx('s.skills.SkillCandidateRevise.5')}
        className="form-control"
        disabled={busy}
        maxLength={500}
        onChange={event => setText(event.target.value)}
        placeholder={tx('s.skills.SkillCandidateRevise.6')}
        rows={2}
        value={text}
      />
      <div>
        <button className="btn btn-secondary" disabled={busy} onClick={onCancel} type="button">{tx('s.skills.SkillCandidateRevise.7')}</button>
        <button className="btn btn-secondary" disabled={busy || !text.trim()} type="submit"><PencilLine size={14} />{busy ? tx('s.skills.SkillCandidateRevise.8') : tx('s.skills.SkillCandidateRevise.9')}</button>
      </div>
    </form>
  );
}

/** 卡片上的改写状态：正在改 / 没改成。 */
export function SkillCandidateRevisionNote({ revision }) {
  if (!revision) return null;
  if (revision.status === 'revising') return <div className="skill-candidate-revision" data-state="revising">{tx('s.skills.SkillCandidateRevise.10')}{revision.instruction}{tx('s.skills.SkillCandidateRevise.11')}</div>;
  return <div className="skill-candidate-revision" data-state="failed" role="alert">{tx('s.skills.SkillCandidateRevise.12')}{revision.instruction}{tx('s.skills.SkillCandidateRevise.13')}{revision.error || tx('s.skills.SkillCandidateRevise.14')}</div>;
}
