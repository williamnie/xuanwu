import { X } from 'lucide-react';
import { useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { Actions, ErrorLine, MeSay, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { cardSelection, DEFAULT_FOLDER, newProjects, profilesLine, removeLine, sourceLabel, stepStatus } from './onboardingModel.js';

const PROJECTS_SHOWN = 6;

// 第 1 步：Pi 只读 Codex / Claude，整理成一张汇总卡；用户去掉不对的行，一次收下。
export default function OnboardingKnowStep({ view, onView, onSkip, onTalk }) {
  const card = view.know_card;
  const [selection, setSelection] = useState(() => cardSelection(card));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [folderDeclined, setFolderDeclined] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const done = stepStatus(view, 'know') === 'done';

  const run = async (kind, action) => {
    setBusy(kind);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err.message || '没做成，再试一次');
    } finally {
      setBusy('');
    }
  };
  const applyCard = next => {
    onView(current => ({ ...current, know_card: next }));
    setSelection(cardSelection(next));
  };
  const scan = () => run('scan', async () => applyCard((await onboardingApi.scan()).card));
  const readFolder = () => run('folder', async () => {
    const result = await onboardingApi.authorizeFolder(DEFAULT_FOLDER);
    onView(current => ({ ...current, authorized_dirs: [...(current.authorized_dirs || []), result.dir] }));
    applyCard(result.card);
  });
  const accept = withProjects => run('accept', async () => {
    const addPaths = withProjects ? newProjects(card).map(project => project.path) : [];
    onView(await onboardingApi.accept({ ...selection, addPaths }));
  });

  if (done) {
    const total = (card?.projects || []).filter(project => project.project_id).length;
    return (
      <PiSay>
        <p className="onboarding-say">收下了。{total ? <>{total} 个项目都在<strong>圈子</strong>里。</> : null}{profilesLine(view.profiles) ? ` ${profilesLine(view.profiles)}。` : ''}</p>
      </PiSay>
    );
  }
  if (!card) {
    return (
      <PiSay>
        <p className="onboarding-say">你好，我是 Pi。我先看看你在这台电脑上用 Codex 和 Claude Code 做过的项目，好认识你。<strong>只读，不改任何文件</strong>；别的目录我不会碰，除非你同意。</p>
        {busy === 'scan' ? <Working>正在读 Codex 和 Claude Code 的记忆…</Working> : (
          <Actions>
            <button className="btn btn-primary" onClick={scan} type="button">开始看</button>
            <button className="btn btn-secondary" onClick={onSkip} type="button">先跳过</button>
          </Actions>
        )}
        <ErrorLine error={error} />
      </PiSay>
    );
  }

  const fresh = newProjects(card);
  const shown = expanded ? card.projects : card.projects.slice(0, PROJECTS_SHOWN);
  const askFolder = !folderDeclined && !(view.authorized_dirs || []).length;
  return (
    <>
      <MeSay>开始吧</MeSay>
      <PiSay>
        <p className="onboarding-say">看完了。{sourceLabel(card.counts)}，找到 <strong>{card.projects.length} 个项目</strong>{fresh.length ? `，其中 ${fresh.length} 个还没加入玄武` : ''}。我整理成下面这样，不对的行点掉就行：</p>
        <PiCard>
          <LineGroup label="关于你" lines={selection.about} onRemove={line => setSelection(current => removeLine(current, 'about', line))} />
          <LineGroup label="你的习惯" lines={selection.habits} onRemove={line => setSelection(current => removeLine(current, 'habits', line))} />
          <span className="onboarding-label">你的项目</span>
          {shown.map(project => (
            <p className="onboarding-line" key={project.path || project.project_id}>
              <strong>{project.name}</strong>
              {!project.project_id ? <span className="onboarding-flag"> · 还没加入玄武</span> : null}
              {project.line ? ` · ${project.line}` : project.mentions ? ` · Codex / Claude 里提到 ${project.mentions} 次` : ''}
            </p>
          ))}
          {card.projects.length > PROJECTS_SHOWN && !expanded ? (
            <button className="onboarding-link" onClick={() => setExpanded(true)} type="button">还有 {card.projects.length - PROJECTS_SHOWN} 个，展开</button>
          ) : null}
          {card.notes?.length ? (
            <p className="onboarding-note">
              {card.notes.join('；')} {busy === 'scan' ? '正在重新整理…' : <button className="onboarding-link" onClick={scan} type="button">重新整理</button>}
            </p>
          ) : null}
          {busy === 'accept' ? <Working>正在收下…</Working> : (
            <Actions>
              <button className="btn btn-primary" onClick={() => accept(false)} type="button">都收下</button>
              {fresh.length ? <button className="btn btn-secondary" onClick={() => accept(true)} type="button">收下，{fresh.length} 个新项目也管起来</button> : null}
              <button className="btn btn-secondary" onClick={onTalk} type="button">有不对的，我说</button>
            </Actions>
          )}
        </PiCard>
        {askFolder ? (
          <>
            <p className="onboarding-say muted">要不要我也看看 {DEFAULT_FOLDER} 下面别的仓库？要你同意我才会读，只看目录名。</p>
            {busy === 'folder' ? <Working>正在看 {DEFAULT_FOLDER}…</Working> : (
              <Actions>
                <button className="btn btn-secondary" onClick={readFolder} type="button">允许读 {DEFAULT_FOLDER}</button>
                <button className="btn btn-secondary" onClick={() => setFolderDeclined(true)} type="button">不用</button>
              </Actions>
            )}
          </>
        ) : null}
        <ErrorLine error={error} />
      </PiSay>
    </>
  );
}

function LineGroup({ label, lines, onRemove }) {
  if (!lines.length) return null;
  return (
    <>
      <span className="onboarding-label">{label}</span>
      <ul className="onboarding-lines">
        {lines.map(line => (
          <li key={line}>
            <span>{line}</span>
            <button aria-label={`去掉：${line}`} className="onboarding-remove" onClick={() => onRemove(line)} title="这条不对，去掉" type="button"><X size={13} /></button>
          </li>
        ))}
      </ul>
    </>
  );
}
