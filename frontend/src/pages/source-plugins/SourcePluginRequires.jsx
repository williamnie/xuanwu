import { ArrowUp, RefreshCw } from 'lucide-react';
import { cliUpdateFor, cliUpgradeLabel } from './sourcePluginsModel.js';

// 概览 · REQUIRES：依赖程序在不在；声明了 update 的程序再显示当前版本、新版本与"升级"（用户点了才升级）。
export default function SourcePluginRequires({ plugin, checks = null, upgrades = {}, upgradeBusy = '', onUpgrade }) {
  return (
    <section className="source-plugin-block" aria-label="依赖">
      <h4 className="ds-mono-label">REQUIRES</h4>
      {plugin.requires?.length ? (
        <ul className="source-plugin-requires">
          {plugin.requires.map(item => {
            const missing = checks?.requires_missing?.includes(item.bin);
            return (
              <li key={item.bin}>
                <div className="source-plugin-require-row">
                  <code>{item.bin}</code>
                  <span className="source-plugin-pill" data-tone={!checks ? 'muted' : missing ? 'error' : 'success'}>{!checks ? 'UNCHECKED' : missing ? 'MISSING' : 'FOUND'}</span>
                  {missing && item.install_doc ? <a href={item.install_doc} rel="noreferrer" target="_blank">安装说明</a> : null}
                  {!missing ? (
                    <CliUpdate
                      busy={upgradeBusy === item.bin}
                      installDoc={item.install_doc}
                      onUpgrade={() => onUpgrade?.(item.bin)}
                      update={cliUpdateFor(plugin, checks, item.bin)}
                      upgrade={upgrades[item.bin]}
                    />
                  ) : null}
                </div>
                {upgrades[item.bin] ? (
                  <div className="source-plugin-login" aria-live="polite">
                    <span className="ds-mono-label">UPGRADE · {String(upgrades[item.bin].state).toUpperCase()} · {String(upgrades[item.bin].method).toUpperCase()}</span>
                    <pre className="source-plugin-terminal">{upgrades[item.bin].output || '等待升级程序输出…'}</pre>
                    <small>{cliUpgradeLabel(upgrades[item.bin])}</small>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : <p className="source-plugin-muted">不依赖外部程序</p>}
    </section>
  );
}

/** 依赖程序版本：当前版本；有新版本时给 UPDATE pill 和"升级"（能自动升级时）或安装说明。 */
function CliUpdate({ update, upgrade, busy, installDoc, onUpgrade }) {
  if (!update) return null;
  const running = upgrade?.state === 'running';
  return (
    <>
      {update.current ? <span className="source-plugin-muted">v{update.current}</span> : null}
      {update.available ? <span className="source-plugin-pill" data-tone="warning" title={`npm ${update.package} 最新 ${update.latest}`}>UPDATE · v{update.latest}</span> : null}
      {update.available && update.method !== 'manual' ? (
        <button className="btn btn-secondary" disabled={busy || running} onClick={onUpgrade} type="button">
          {running ? <RefreshCw className="is-spinning" size={14} /> : <ArrowUp size={14} />}{running ? '升级中…' : '升级'}
        </button>
      ) : null}
      {update.available && update.method === 'manual' && installDoc ? <a href={installDoc} rel="noreferrer" target="_blank">手动升级说明</a> : null}
      {!update.available && update.current && update.latest ? <span className="source-plugin-muted">已是最新</span> : null}
      {update.error ? <span className="source-plugin-issue">{update.error}</span> : null}
    </>
  );
}
