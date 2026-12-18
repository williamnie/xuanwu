import { ArrowUp, Download, RefreshCw } from 'lucide-react';
import { cliUpdateFor, cliUpgradeLabel } from './sourcePluginsModel.js';
import { tx } from '../../i18n/tx.js';

// 概览 · REQUIRES：依赖程序在不在；声明了 update 的程序再显示当前版本、新版本与"升级"（用户点了才升级）。
export default function SourcePluginRequires({ plugin, checks = null, upgrades = {}, upgradeBusy = '', onUpgrade, install = null, installing = false, onInstall }) {
  return (
    <section className="source-plugin-block" aria-label={tx('s.source-plugins.SourcePluginRequires.1')}>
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
                  {missing && item.install_doc ? <a href={item.install_doc} rel="noreferrer" target="_blank">{tx('s.source-plugins.SourcePluginRequires.2')}</a> : null}
                  {missing && item.install === 'ready' && onInstall ? (
                    <button className="btn btn-secondary" disabled={installing} onClick={() => onInstall(item.bin)} type="button">
                      {installing ? <RefreshCw className="is-spinning" size={14} /> : <Download size={14} />}{installing ? tx('s.source-plugins.SourcePluginRequires.10') : tx('s.source-plugins.SourcePluginRequires.11')}
                    </button>
                  ) : null}
                  {missing && item.install === 'needs_npm' ? <span className="source-plugin-issue">{tx('s.source-plugins.SourcePluginRequires.12')}</span> : null}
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
                {install?.bin === item.bin ? (
                  <div className="source-plugin-login" aria-live="polite">
                    <span className="ds-mono-label">INSTALL · {String(install.state).toUpperCase()}</span>
                    <pre className="source-plugin-terminal">{install.output}</pre>
                  </div>
                ) : null}
                {upgrades[item.bin] ? (
                  <div className="source-plugin-login" aria-live="polite">
                    <span className="ds-mono-label">UPGRADE · {String(upgrades[item.bin].state).toUpperCase()} · {String(upgrades[item.bin].method).toUpperCase()}</span>
                    <pre className="source-plugin-terminal">{upgrades[item.bin].output || tx('s.source-plugins.SourcePluginRequires.3')}</pre>
                    <small>{cliUpgradeLabel(upgrades[item.bin])}</small>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : <p className="source-plugin-muted">{tx('s.source-plugins.SourcePluginRequires.4')}</p>}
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
      {update.available ? <span className="source-plugin-pill" data-tone="warning" title={tx('s.source-plugins.SourcePluginRequires.5', { package: update.package, latest: update.latest })}>UPDATE · v{update.latest}</span> : null}
      {update.available && update.method !== 'manual' ? (
        <button className="btn btn-secondary" disabled={busy || running} onClick={onUpgrade} type="button">
          {running ? <RefreshCw className="is-spinning" size={14} /> : <ArrowUp size={14} />}{running ? tx('s.source-plugins.SourcePluginRequires.6') : tx('s.source-plugins.SourcePluginRequires.7')}
        </button>
      ) : null}
      {update.available && update.method === 'manual' && installDoc ? <a href={installDoc} rel="noreferrer" target="_blank">{tx('s.source-plugins.SourcePluginRequires.8')}</a> : null}
      {!update.available && update.current && update.latest ? <span className="source-plugin-muted">{tx('s.source-plugins.SourcePluginRequires.9')}</span> : null}
      {update.error ? <span className="source-plugin-issue">{update.error}</span> : null}
    </>
  );
}
