import DeliveryEffectivenessSection from './command-center/DeliveryEffectivenessSection.jsx';
import CodexUsagePanel from '../components/CodexUsagePanel.jsx';
import AttentionSection from './command-center/AttentionSection.jsx';
import './Analytics.css';
import { tx } from '../i18n/tx.js';

export default function Analytics() {
  return <div className="analytics-page bg-grid-tech">
    <header className="analytics-intro">
      <h1>{tx('s.Analytics.1')}</h1>
      <p>{tx('s.Analytics.2')}</p>
    </header>
    <DeliveryEffectivenessSection />
    <CodexUsagePanel />
    {/* 自动运维从待我处理挪到这里（personal-agent-experience 10.1）：要你动手的告警仍在待我处理的卡片里。 */}
    <AttentionSection />
  </div>;
}
