import DeliveryEffectivenessSection from './command-center/DeliveryEffectivenessSection.jsx';
import CodexUsagePanel from '../components/CodexUsagePanel.jsx';
import AttentionSection from './command-center/AttentionSection.jsx';
import './Analytics.css';

export default function Analytics() {
  return <div className="analytics-page bg-grid-tech">
    <header className="analytics-intro">
      <div className="analytics-intro-kicker font-mono"><span>07 TELEMETRY_ANALYTICS</span></div>
      <h1>统计分析</h1>
      <p>任务交付得怎么样，AI 用了多少，玄武自己修好了哪些问题。</p>
    </header>
    <DeliveryEffectivenessSection />
    <CodexUsagePanel />
    {/* 自动运维从待我处理挪到这里（personal-agent-experience 10.1）：要你动手的告警仍在待我处理的卡片里。 */}
    <AttentionSection />
  </div>;
}
