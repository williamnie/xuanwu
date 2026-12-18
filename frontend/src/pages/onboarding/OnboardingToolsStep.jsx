import { useEffect, useState } from 'react';
import { tx } from '../../i18n/tx.js';
import { Actions, ErrorLine, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { loadTools, readToolInstall, startToolInstall } from './onboardingTools.js';

const INSTALL_POLL_MS = 2000;

// 第 1 步：一上来就告诉用户玄武要靠哪些工具，勾上用得到的一起装；已经装好的（比如由 Agent 代装的）直接标出来。
export default function OnboardingToolsStep({ done, onDone, onSkip }) {
  const [tools, setTools] = useState(null);
  const [picked, setPicked] = useState([]);
  const [views, setViews] = useState({});
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    loadTools().then(async list => {
      // 刷新页面时接着显示还在跑的安装。
      const reads = await Promise.all(list.map(tool => tool.installed ? null : readToolInstall(tool).catch(() => null)));
      if (!alive) return;
      setViews(Object.fromEntries(list.flatMap((tool, index) => reads[index]?.state === 'running' ? [[tool.bin, reads[index]]] : [])));
      setTools(list);
    }).catch(err => { if (alive) { setTools([]); setError(err.message || String(err)); } });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const running = (tools || []).filter(tool => views[tool.bin]?.state === 'running');
    if (running.length === 0) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      // 取进度失败就保持原状，下一轮再取。
      const reads = await Promise.all(running.map(tool => readToolInstall(tool).catch(() => null)));
      if (cancelled) return;
      const next = { ...views };
      running.forEach((tool, index) => { if (reads[index]) next[tool.bin] = reads[index]; });
      setViews(next);
      if (Object.values(next).every(view => view.state === 'succeeded')) onDone();
    }, INSTALL_POLL_MS);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [onDone, tools, views]);

  const ready = tool => tool.installed || views[tool.bin]?.state === 'succeeded';
  const missing = (tools || []).filter(tool => !ready(tool));
  const chosen = missing.filter(tool => picked.includes(tool.bin) && tool.install === 'ready');
  const busy = starting || Object.values(views).some(view => view.state === 'running');

  const installChosen = async () => {
    setStarting(true);
    setError('');
    const results = await Promise.allSettled(chosen.map(startToolInstall));
    setViews(current => ({ ...current, ...Object.fromEntries(results.flatMap((result, index) => result.value ? [[chosen[index].bin, result.value]] : [])) }));
    setError(results.find(result => result.status === 'rejected')?.reason?.message || '');
    setStarting(false);
  };

  if (done) return <PiSay><p className="onboarding-say">{tx('onboarding.tools.done')}</p></PiSay>;
  if (tools === null) return <PiSay><Working>{tx('onboarding.tools.checking')}</Working></PiSay>;
  const shown = tools.filter(tool => ['running', 'failed'].includes(views[tool.bin]?.state));
  const allReady = tools.length > 0 && missing.length === 0;
  return (
    <PiSay>
      <p className="onboarding-say">{tx(allReady ? 'onboarding.tools.allReady' : 'onboarding.tools.intro')}</p>
      <fieldset className="onboarding-bind" disabled={busy}>
        <legend className="onboarding-label">{tx('onboarding.tools.legend')}</legend>
        {tools.map(tool => (
          <label className="onboarding-bind-option onboarding-tool" key={tool.bin}>
            <input
              checked={ready(tool) || picked.includes(tool.bin)}
              disabled={ready(tool) || tool.install !== 'ready'}
              onChange={event => setPicked(current => event.target.checked ? [...current, tool.bin] : current.filter(bin => bin !== tool.bin))}
              type="checkbox"
            />
            <span>
              <strong>{tool.name}</strong> · {tool.bin}{ready(tool) ? ` · ${tx('onboarding.tools.installed')}` : ''}
              <small>{tool.use}</small>
              {!ready(tool) && tool.install === 'needs_npm' ? <small>{tx('onboarding.messages.needsNode')} <a className="onboarding-link" href="https://nodejs.org/" rel="noreferrer" target="_blank">nodejs.org</a></small> : null}
            </span>
          </label>
        ))}
      </fieldset>
      {shown.map(tool => (
        <PiCard key={tool.bin} label={`${tool.bin} · ${views[tool.bin].state}`}>
          <pre className="onboarding-terminal">{views[tool.bin].output}</pre>
          {views[tool.bin].state === 'failed' && tool.doc ? <a className="onboarding-link" href={tool.doc} rel="noreferrer" target="_blank">{tx('s.onboarding.OnboardingMessagesStep.17')}</a> : null}
        </PiCard>
      ))}
      {busy ? <Working>{tx('onboarding.messages.installing')}</Working> : null}
      <ErrorLine error={error || (!busy && shown.length > 0 ? tx('onboarding.messages.installFailed') : '')} />
      <Actions>
        {allReady
          ? <button className="btn btn-primary" onClick={onDone} type="button">{tx('onboarding.tools.next')}</button>
          : (
            <>
              <button className="btn btn-primary" disabled={busy || chosen.length === 0} onClick={installChosen} type="button">{tx('onboarding.tools.install')}</button>
              <button className="btn btn-secondary" disabled={busy} onClick={onSkip} type="button">{tx('onboarding.tools.skip')}</button>
            </>
          )}
      </Actions>
    </PiSay>
  );
}
