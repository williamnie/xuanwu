import { useCallback, useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { selfIdValue, settingsDraft, settingsPayload } from '../source-plugins/sourcePluginsModel.js';
import { Actions, ErrorLine, MeSay, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { pluginStage, selfSetting } from './onboardingModel.js';
import { useToolInstall } from '../useToolInstall.js';
import { tx, txParts } from '../../i18n/tx.js';

const LOGIN_POLL_MS = 2000;
// 开发调试用的来源（读本地 JSONL 文件），上手时不拿出来问用户。
const DEV_ONLY_PLUGINS = new Set(['jsonl-file']);

// 第 3 步：用户只选"钉钉 / 飞书"；安装、登录、启用由 Pi 一路做下去，本人身份由 Pi 从消息里认出来再问一句。
export default function OnboardingMessagesStep({ done, onDone, onSkip }) {
  const [plugins, setPlugins] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [phase, setPhase] = useState('');
  const [login, setLogin] = useState(null);
  const [candidate, setCandidate] = useState(undefined);
  const [missing, setMissing] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    sourcePluginsApi.list().then(data => setPlugins((data?.plugins || []).filter(plugin => !DEV_ONLY_PLUGINS.has(plugin.id)))).catch(err => { setPlugins([]); setError(err.message || tx('s.onboarding.OnboardingMessagesStep.1')); });
  }, []);

  const findSelf = useCallback(async plugin => {
    setPhase('self');
    const result = await sourcePluginsApi.selfCandidates(plugin.id).catch(() => null);
    const already = (result?.self_ids || []).length > 0;
    setCandidate(already ? null : (result?.candidates || [])[0] || null);
    setPhase(already ? 'ready' : 'ask-self');
  }, []);

  const advance = useCallback(async plugin => {
    setError('');
    let current = plugin;
    try {
      // 先检查再安装：缺命令行工具时安装接口会直接拒绝，得先告诉用户去装什么。
      setPhase('check');
      let checks = await sourcePluginsApi.checks(current.id);
      if (!checks?.requires_missing?.length && !current.installed) {
        setPhase('install');
        current = await sourcePluginsApi.install(current.id);
        setPhase('check');
        checks = await sourcePluginsApi.checks(current.id);
      }
      if (checks?.requires_missing?.length) {
        const requires = current.requires || plugin.requires || [];
        setMissing(checks.requires_missing.map(bin => {
          const item = requires.find(entry => entry.bin === bin);
          return { bin, doc: item?.install_doc || '', install: item?.install || '' };
        }));
        setChosen(current);
        setPhase('missing');
        return;
      }
      setMissing([]);
      if (pluginStage(current, checks) === 'login' && current.auth?.login) {
        setPhase('login');
        setLogin((await sourcePluginsApi.startLogin(current.id))?.login || null);
        setChosen(current);
        return;
      }
      if (!current.enabled) { setPhase('enable'); current = await sourcePluginsApi.enable(current.id); }
      setChosen(current);
      await findSelf(current);
    } catch (err) {
      setPhase('');
      setError(err.message || tx('s.onboarding.OnboardingMessagesStep.2'));
    }
  }, [findSelf]);

  // 缺的小工具能一键装就直接装；装好后接着往下走（登录、启用、认本人）。
  const { install, installing, installError, run: installTool, setInstall } = useToolInstall({
    start: async bin => (await sourcePluginsApi.cliInstall(chosen.id, bin))?.install,
    read: async bin => (await sourcePluginsApi.cliInstallStatus(chosen.id, bin))?.install,
    onInstalled: () => { setInstall(null); void advance(chosen); },
  });
  const installable = missing.find(item => item.install === 'ready');

  // 登录进行中每 2s 看一次进度；结束后接着往下走（启用、认本人）。
  useEffect(() => {
    if (phase !== 'login' || login?.state !== 'running' || !chosen) return undefined;
    const timer = setTimeout(async () => {
      const data = await sourcePluginsApi.loginStatus(chosen.id).catch(() => null);
      const next = data?.login || null;
      setLogin(next);
      if (next && next.state !== 'running') void advance(chosen);
    }, LOGIN_POLL_MS);
    return () => clearTimeout(timer);
  }, [advance, chosen, login, phase]);

  const confirmSelf = async () => {
    const setting = selfSetting(chosen);
    if (!setting || !candidate) return;
    setPhase('saving');
    try {
      const draft = settingsDraft(chosen);
      draft.values[setting.key] = selfIdValue(setting, draft.values[setting.key], candidate.sender_key);
      const saved = await sourcePluginsApi.saveSettings(chosen.id, settingsPayload(chosen, draft));
      if (saved?.running ?? chosen.running) await sourcePluginsApi.restart(chosen.id).catch(() => null);
      setPhase('ready');
    } catch (err) {
      setPhase('ask-self');
      setError(err.message || tx('s.onboarding.OnboardingMessagesStep.3'));
    }
  };

  if (done) return <PiSay><p className="onboarding-say">{tx('s.onboarding.OnboardingMessagesStep.4')}</p></PiSay>;
  if (plugins === null) return <PiSay><Working>{tx('s.onboarding.OnboardingMessagesStep.5')}</Working></PiSay>;
  return (
    <>
      <PiSay>
        <p className="onboarding-say">{tx('s.onboarding.OnboardingMessagesStep.6')}</p>
        {!chosen && !phase ? (
          <Actions>
            {plugins.map(plugin => <button className="btn btn-secondary" key={plugin.id} onClick={() => advance(plugin)} type="button">{plugin.name}</button>)}
            <button className="btn btn-secondary" onClick={onSkip} type="button">{tx('s.onboarding.OnboardingMessagesStep.7')}</button>
          </Actions>
        ) : null}
        {plugins.length === 0 ? <p className="onboarding-note">{tx('s.onboarding.OnboardingMessagesStep.8')}</p> : null}
        <ErrorLine error={error} />
      </PiSay>
      {chosen || phase ? <MeSay>{chosen?.name || tx('s.onboarding.OnboardingMessagesStep.9')}</MeSay> : null}
      {['install', 'check', 'enable'].includes(phase) ? <PiSay><Working>{{ install: tx('s.onboarding.OnboardingMessagesStep.10'), check: tx('s.onboarding.OnboardingMessagesStep.11'), enable: tx('s.onboarding.OnboardingMessagesStep.12') }[phase]}</Working></PiSay> : null}
      {phase === 'missing' ? (
        <PiSay>
          <p className="onboarding-say">{tx(installable ? 'onboarding.messages.installTools' : 'onboarding.messages.missingTools', { source: chosen?.name || '', tools: missing.map(item => item.bin).join(tx('s.onboarding.OnboardingMessagesStep.15')) })}</p>
          <ul className="onboarding-lines plain">
            {missing.map(item => (
              <li key={item.bin}><span><strong>{item.bin}</strong>{item.doc ? <> · <a className="onboarding-link" href={item.doc} rel="noreferrer" target="_blank">{tx('s.onboarding.OnboardingMessagesStep.17')}</a></> : null}{item.install === 'needs_npm' ? <> · {tx('onboarding.messages.needsNode')} <a className="onboarding-link" href="https://nodejs.org/" rel="noreferrer" target="_blank">nodejs.org</a></> : null}</span></li>
            ))}
          </ul>
          {install ? (
            <PiCard label={`INSTALL · ${String(install.state).toUpperCase()}`}>
              <pre className="onboarding-terminal">{install.output}</pre>
            </PiCard>
          ) : null}
          {installing ? <Working>{tx('onboarding.messages.installing')}</Working> : null}
          <ErrorLine error={installError || (install?.state === 'failed' ? tx('onboarding.messages.installFailed') : '')} />
          <Actions>
            {installable ? <button className="btn btn-primary" disabled={installing} onClick={() => installTool(installable.bin)} type="button">{tx('onboarding.messages.installNow')}</button> : null}
            <button className={`btn ${installable ? 'btn-secondary' : 'btn-primary'}`} disabled={installing} onClick={() => { setInstall(null); void advance(chosen); }} type="button">{tx('s.onboarding.OnboardingMessagesStep.18')}</button>
            <button className="btn btn-secondary" onClick={onSkip} type="button">{tx('s.onboarding.OnboardingMessagesStep.7')}</button>
          </Actions>
        </PiSay>
      ) : null}
      {phase === 'login' ? (
        <PiSay>
          <p className="onboarding-say">{tx('s.onboarding.OnboardingMessagesStep.19')}</p>
          <PiCard label={`LOGIN · ${String(login?.state || 'starting').toUpperCase()}`}>
            <pre className="onboarding-terminal">{login?.output || tx('s.onboarding.OnboardingMessagesStep.20')}</pre>
          </PiCard>
        </PiSay>
      ) : null}
      {phase === 'self' ? <PiSay><Working>{tx('s.onboarding.OnboardingMessagesStep.21')}</Working></PiSay> : null}
      {phase === 'ask-self' || phase === 'saving' ? (
        <PiSay>
          {candidate ? (
            <>
              <p className="onboarding-say">{txParts('onboarding.messages.askSelf', { name: <strong>{candidate.name}</strong>, count: candidate.direct_chats })}</p>
              <Actions>
                <button className="btn btn-primary" disabled={phase === 'saving'} onClick={confirmSelf} type="button">{tx('s.onboarding.OnboardingMessagesStep.25')}</button>
                <button className="btn btn-secondary" disabled={phase === 'saving'} onClick={() => { setCandidate(null); setPhase('ready'); }} type="button">{tx('s.onboarding.OnboardingMessagesStep.26')}</button>
              </Actions>
            </>
          ) : (
            <p className="onboarding-say">{tx('onboarding.messages.cannotFindSelf', { source: chosen?.name || '' })}</p>
          )}
        </PiSay>
      ) : null}
      {phase === 'ready' || (phase === 'ask-self' && !candidate) ? (
        <PiSay>
          <p className="onboarding-say">{tx('onboarding.messages.connected', { source: chosen?.name || '' })}</p>
          <Actions><button className="btn btn-primary" onClick={onDone} type="button">{tx('s.onboarding.OnboardingMessagesStep.30')}</button></Actions>
        </PiSay>
      ) : null}
    </>
  );
}
