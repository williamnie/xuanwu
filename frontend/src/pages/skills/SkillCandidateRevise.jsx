import { useState } from 'react';
import { PencilLine } from 'lucide-react';
import { skillCandidatesApi } from '../../api/skillCandidates.js';
import { message } from '../../store/toastStore.js';

/** ADR-XW-0101：候选技能「改一下」。说一句话交给玄武改，后台改写，改完这张卡更新。 */
/** 打开输入框后由输入框自己的「取消」收起，这里不再重复一个取消。 */
export function SkillCandidateReviseButton({ disabled = false, open, onToggle }) {
  if (open) return null;
  return (
    <button aria-expanded={false} className="btn btn-secondary" disabled={disabled} onClick={onToggle} type="button">
      <PencilLine size={14} />改一下
    </button>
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
      message.success(result?.status === 'already_revising' ? '玄武还在改上一句，改好后再说' : '交给玄武改了，改好后这张卡会更新');
      setText('');
      onSubmitted?.();
    } catch (error) {
      message.error(error?.message || '没交上去，请重试');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="skill-candidate-revise" onSubmit={submit}>
      <textarea
        aria-label="要改什么"
        className="form-control"
        disabled={busy}
        maxLength={500}
        onChange={event => setText(event.target.value)}
        placeholder="说一句哪里不对，例如：只允许 staging；回复口吻再随意一点"
        rows={2}
        value={text}
      />
      <div>
        <button className="btn btn-secondary" disabled={busy} onClick={onCancel} type="button">取消</button>
        <button className="btn btn-secondary" disabled={busy || !text.trim()} type="submit"><PencilLine size={14} />{busy ? '提交中…' : '交给玄武改'}</button>
      </div>
    </form>
  );
}

/** 卡片上的改写状态：正在改 / 没改成。 */
export function SkillCandidateRevisionNote({ revision }) {
  if (!revision) return null;
  if (revision.status === 'revising') return <div className="skill-candidate-revision" data-state="revising">玄武正在按「{revision.instruction}」改…</div>;
  return <div className="skill-candidate-revision" data-state="failed" role="alert">没改成「{revision.instruction}」：{revision.error || '请换个说法再试'}</div>;
}
