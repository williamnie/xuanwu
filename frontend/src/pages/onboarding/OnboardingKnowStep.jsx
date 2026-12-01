import { X } from 'lucide-react';
import { useState } from 'react';
import { onboardingApi } from '../../api/onboarding.js';
import { Actions, ErrorLine, MeSay, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { cardSelection, DEFAULT_FOLDER, newProjects, profilesLine, removeLine, sourceLabel, stepStatus } from './onboardingModel.js';
import { tx, txParts } from '../../i18n/tx.js';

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
      setError(err.message || tx('s.onboarding.OnboardingKnowStep.1'));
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
        <p className="onboarding-say">{tx('s.onboarding.OnboardingKnowStep.2')}{total ? txParts('onboarding.know.acceptedProjects', { total, circle: <strong>{tx('s.onboarding.OnboardingKnowStep.4')}</strong> }) : null}{profilesLine(view.profiles) ? tx('s.onboarding.OnboardingKnowStep.6', { profilesLine: profilesLine(view.profiles) }) : ''}</p>
      </PiSay>
    );
  }
  if (!card) {
    return (
      <PiSay>
        <p className="onboarding-say">{txParts('onboarding.know.intro', { readOnly: <strong>{tx('s.onboarding.OnboardingKnowStep.8')}</strong> })}</p>
        {busy === 'scan' ? <Working>{tx('s.onboarding.OnboardingKnowStep.10')}</Working> : (
          <Actions>
            <button className="btn btn-primary" onClick={scan} type="button">{tx('s.onboarding.OnboardingKnowStep.11')}</button>
            <button className="btn btn-secondary" onClick={onSkip} type="button">{tx('s.onboarding.OnboardingKnowStep.12')}</button>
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
      <MeSay>{tx('s.onboarding.OnboardingKnowStep.13')}</MeSay>
      <PiSay>
        <p className="onboarding-say">{txParts('onboarding.know.scanned', { sources: sourceLabel(card.counts), projects: <strong>{tx('onboarding.know.projectCount', { count: card.projects.length })}</strong>, fresh: fresh.length ? tx('s.onboarding.OnboardingKnowStep.17', { freshLength: fresh.length }) : '' })}</p>
        <PiCard>
          <LineGroup label={tx('s.onboarding.OnboardingKnowStep.19')} lines={selection.about} onRemove={line => setSelection(current => removeLine(current, 'about', line))} />
          <LineGroup label={tx('s.onboarding.OnboardingKnowStep.20')} lines={selection.habits} onRemove={line => setSelection(current => removeLine(current, 'habits', line))} />
          <span className="onboarding-label">{tx('s.onboarding.OnboardingKnowStep.21')}</span>
          {shown.map(project => (
            <p className="onboarding-line" key={project.path || project.project_id}>
              <strong>{project.name}</strong>
              {!project.project_id ? <span className="onboarding-flag"> {tx('s.onboarding.OnboardingKnowStep.22')}</span> : null}
              {project.line ? ` · ${project.line}` : project.mentions ? tx('s.onboarding.OnboardingKnowStep.23', { mentions: project.mentions }) : ''}
            </p>
          ))}
          {card.projects.length > PROJECTS_SHOWN && !expanded ? (
            <button className="onboarding-link" onClick={() => setExpanded(true)} type="button">{tx('onboarding.know.showMore', { count: card.projects.length - PROJECTS_SHOWN })}</button>
          ) : null}
          {card.notes?.length ? (
            <p className="onboarding-note">
              {card.notes.join(tx('s.onboarding.OnboardingKnowStep.26'))} {busy === 'scan' ? tx('s.onboarding.OnboardingKnowStep.27') : <button className="onboarding-link" onClick={scan} type="button">{tx('s.onboarding.OnboardingKnowStep.28')}</button>}
            </p>
          ) : null}
          {busy === 'accept' ? <Working>{tx('s.onboarding.OnboardingKnowStep.29')}</Working> : (
            <Actions>
              <button className="btn btn-primary" onClick={() => accept(false)} type="button">{tx('s.onboarding.OnboardingKnowStep.30')}</button>
              {fresh.length ? <button className="btn btn-secondary" onClick={() => accept(true)} type="button">{tx('onboarding.know.acceptWithProjects', { count: fresh.length })}</button> : null}
              <button className="btn btn-secondary" onClick={onTalk} type="button">{tx('s.onboarding.OnboardingKnowStep.33')}</button>
            </Actions>
          )}
        </PiCard>
        {askFolder ? (
          <>
            <p className="onboarding-say muted">{tx('onboarding.know.askFolder', { folder: DEFAULT_FOLDER })}</p>
            {busy === 'folder' ? <Working>{tx('onboarding.know.readingFolder', { folder: DEFAULT_FOLDER })}</Working> : (
              <Actions>
                <button className="btn btn-secondary" onClick={readFolder} type="button">{tx('onboarding.know.allowFolder', { folder: DEFAULT_FOLDER })}</button>
                <button className="btn btn-secondary" onClick={() => setFolderDeclined(true)} type="button">{tx('s.onboarding.OnboardingKnowStep.38')}</button>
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
            <button aria-label={tx('s.onboarding.OnboardingKnowStep.39', { line })} className="onboarding-remove" onClick={() => onRemove(line)} title={tx('s.onboarding.OnboardingKnowStep.40')} type="button"><X size={13} /></button>
          </li>
        ))}
      </ul>
    </>
  );
}
