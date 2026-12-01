import { useCallback, useEffect, useState } from 'react';
import { sourcePluginsApi } from '../../api/sourcePlugins.js';
import { selfIdValue, settingsDraft, settingsPayload } from '../source-plugins/sourcePluginsModel.js';
import { Actions, ErrorLine, MeSay, PiCard, PiSay, Working } from './onboardingParts.jsx';
import { pluginStage, selfSetting } from './onboardingModel.js';

const LOGIN_POLL_MS = 2000;
// 开发调试用的来源（读本地 JSONL 文件），上手时不拿出来问用户。
const DEV_ONLY_PLUGINS = new Set(['jsonl-file']);

// 第 2 步：用户只选"钉钉 / 飞书"；安装、登录、启用由 Pi 一路做下去，本人身份由 Pi 从消息里认出来再问一句。
export default function OnboardingMessagesStep({ done, onDone, onSkip }) {
  const [plugins, setPlugins] = useState(null);
  const [chosen, setChosen] = useState(null);
  const [phase, setPhase] = useState('');
  const [login, setLogin] = useState(null);
  const [candidate, setCandidate] = useState(undefined);
  const [missing, setMissing] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    sourcePluginsApi.list().then(data => setPlugins((data?.plugins || []).filter(plugin => !DEV_ONLY_PLUGINS.has(plugin.id)))).catch(err => { setPlugins([]); setError(err.message || '读不到消息来源'); });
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
        setMissing(checks.requires_missing.map(bin => ({ bin, doc: requires.find(item => item.bin === bin)?.install_doc || '' })));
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
      setError(err.message || '没接上，再试一次');
    }
  }, [findSelf]);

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
      setError(err.message || '没保存上');
    }
  };

  if (done) return <PiSay><p className="onboarding-say">消息接好了。同事找你的事，我会先过一遍。</p></PiSay>;
  if (plugins === null) return <PiSay><Working>正在看有哪些消息来源…</Working></PiSay>;
  return (
    <>
      <PiSay>
        <p className="onboarding-say">接下来接上你的消息，这样同事找你的事我能先过一遍。你平时用哪个？</p>
        {!chosen && !phase ? (
          <Actions>
            {plugins.map(plugin => <button className="btn btn-secondary" key={plugin.id} onClick={() => advance(plugin)} type="button">{plugin.name}</button>)}
            <button className="btn btn-secondary" onClick={onSkip} type="button">先不接</button>
          </Actions>
        ) : null}
        {plugins.length === 0 ? <p className="onboarding-note">还没有可用的消息来源插件，可以之后在 设置 · 消息来源 里装。</p> : null}
        <ErrorLine error={error} />
      </PiSay>
      {chosen || phase ? <MeSay>{chosen?.name || '这个'}</MeSay> : null}
      {['install', 'check', 'enable'].includes(phase) ? <PiSay><Working>{{ install: '正在安装…', check: '正在检查登录…', enable: '正在启用…' }[phase]}</Working></PiSay> : null}
      {phase === 'missing' ? (
        <PiSay>
          <p className="onboarding-say">接 {chosen?.name} 之前，这台电脑上还要先装一个小工具：{missing.map(item => item.bin).join('、')}。按下面的说明装好，回来点「装好了」。</p>
          <ul className="onboarding-lines plain">
            {missing.map(item => (
              <li key={item.bin}><span><strong>{item.bin}</strong>{item.doc ? <> · <a className="onboarding-link" href={item.doc} rel="noreferrer" target="_blank">安装说明</a></> : null}</span></li>
            ))}
          </ul>
          <Actions>
            <button className="btn btn-primary" onClick={() => advance(chosen)} type="button">装好了，再试一次</button>
            <button className="btn btn-secondary" onClick={onSkip} type="button">先不接</button>
          </Actions>
        </PiSay>
      ) : null}
      {phase === 'login' ? (
        <PiSay>
          <p className="onboarding-say">要先登录一下。按下面的提示操作（扫码或打开链接），登好了我接着往下走。</p>
          <PiCard label={`LOGIN · ${String(login?.state || 'starting').toUpperCase()}`}>
            <pre className="onboarding-terminal">{login?.output || '等待登录程序输出…'}</pre>
          </PiCard>
        </PiSay>
      ) : null}
      {phase === 'self' ? <PiSay><Working>正在从消息里认你…</Working></PiSay> : null}
      {phase === 'ask-self' || phase === 'saving' ? (
        <PiSay>
          {candidate ? (
            <>
              <p className="onboarding-say">我在消息里看到 <strong>{candidate.name}</strong> 出现在 {candidate.direct_chats} 个不同的单聊里，这是你吧？认出你以后，你自己回过的事我就不会再当成待办。</p>
              <Actions>
                <button className="btn btn-primary" disabled={phase === 'saving'} onClick={confirmSelf} type="button">是我</button>
                <button className="btn btn-secondary" disabled={phase === 'saving'} onClick={() => { setCandidate(null); setPhase('ready'); }} type="button">不是</button>
              </Actions>
            </>
          ) : (
            <p className="onboarding-say">还认不出你：在 {chosen?.name} 里给两个不同的人各回一条单聊消息，我就能认出来，之后在 设置 · 消息来源 里点一下。</p>
          )}
        </PiSay>
      ) : null}
      {phase === 'ready' || (phase === 'ask-self' && !candidate) ? (
        <PiSay>
          <p className="onboarding-say">{chosen?.name} 已经接上，在收你的单聊和群里 @你 的消息。</p>
          <Actions><button className="btn btn-primary" onClick={onDone} type="button">下一步</button></Actions>
        </PiSay>
      ) : null}
    </>
  );
}
