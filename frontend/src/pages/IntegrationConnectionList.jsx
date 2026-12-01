import { connectionHealth, receiverState } from './integrationConnections.js';
import { tx } from '../i18n/tx.js';

export default function IntegrationConnectionList({ channels, connectors, onConfigure }) {
  const connections = [
    ['github', 'GitHub', tx('s.IntegrationConnectionList.1')],
    ['feishu', tx('s.IntegrationConnectionList.2'), tx('s.IntegrationConnectionList.3')],
    ['telegram', 'Telegram', tx('s.IntegrationConnectionList.3')],
  ];
  return (
    <ul className="settings-connection-list" aria-label={tx('s.IntegrationConnectionList.4')}>
      {connections.map(([id, name, description]) => (
        <li className="settings-connection-row" key={id}>
          <div><strong>{name}</strong><p>{description}</p></div>
          <div className="settings-connection-states" aria-live="polite">
            {id === 'github' ? <>
              <ConnectionState label={tx('s.IntegrationConnectionList.5')} value={connectionHealth(connectors, 'github-events')} />
              <ConnectionState label={tx('s.IntegrationConnectionList.6')} value={connectionHealth(connectors, 'github-issues')} />
            </> : <>
              <ConnectionState label={tx('s.IntegrationConnectionList.7')} value={connectionHealth(connectors, id)} />
              <ConnectionState label={tx('s.IntegrationConnectionList.8')} value={receiverState(channels, id)} />
            </>}
          </div>
          <button className="btn btn-secondary" type="button" aria-label={`${name} ${tx('s.IntegrationConnectionList.9')}`} onClick={() => onConfigure(id)}>{tx('s.IntegrationConnectionList.9')}</button>
        </li>
      ))}
    </ul>
  );
}

function ConnectionState({ label, value }) {
  return <span>{label}{tx('s.IntegrationConnectionList.10')}<strong className={value === 'unknown' ? 'is-unknown' : ''}>{value === 'unknown' ? (tx('s.IntegrationConnectionList.11')) : value}</strong></span>;
}
