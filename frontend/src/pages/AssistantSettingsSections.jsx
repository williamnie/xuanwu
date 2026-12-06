import { PanelLoader } from '../components/TurtleLoader';
import IntegrationConnectionList from './IntegrationConnectionList';
import IntegrationSettingsDrawer from './IntegrationSettingsDrawer';
import { integrationChannelFromHash, loadConnectionStatus } from './integrationConnections.js';
import { connectorsApi } from '../api/connectors.js';
import { RestartAction } from './SettingsChrome';
import { SETTINGS_ADVANCED_SECTIONS, advancedSectionCopy } from './settingsNavigation';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { tx } from '../i18n/tx.js';

const ActivityTimelinePanel = lazy(() => import('./ActivityTimelinePanel'));
const PermissionsSettingsPanel = lazy(() => import('./PermissionsSettingsPanel'));
const NotificationSettingsPanel = lazy(() => import('./NotificationSettingsPanel'));
const DesktopNoticesPanel = lazy(() => import('./DesktopNoticesPanel.jsx'));
const ContactScheduleSettingsPanel = lazy(() => import('./contact/ContactScheduleSettingsPanel.jsx'));
const SourcePluginsPanel = lazy(() => import('./source-plugins/SourcePluginsPanel.jsx'));
const RunnerSettingsPanel = lazy(() => import('./RunnerSettingsPanel'));
const SkillsRuntimePanel = lazy(() => import('./SkillsRuntimePanel'));
const SourcePoliciesPanel = lazy(() => import('./SourcePoliciesPanel'));
const Projects = lazy(() => import('./Projects'));
const ExecutionPresetsPanel = lazy(() => import('./ExecutionPresetsPanel'));
const RemoteAccessTokenPanel = lazy(() => import('./RemoteAccessTokenPanel'));
const MobilePairingPanel = lazy(() => import('./MobilePairingPanel.jsx'));
const RemoteNodesPanel = lazy(() => import('./RemoteNodesPanel'));
const WebSearchSettingsPanel = lazy(() => import('./WebSearchSettingsPanel.jsx'));
const VoiceSettingsPanel = lazy(() => import('./VoiceSettingsPanel.jsx'));
const PiAgentSettingsPanel = lazy(() => import('./PiAgentSettingsPanel'));
const PiMemoryPanel = lazy(() => import('./PiMemoryPanel'));
const MemoryImportPanel = lazy(() => import('./memory/MemoryImportPanel.jsx'));
const TriageDebugPanel = lazy(() => import('./triage-debug/TriageDebugPanel.jsx'));
const AutonomyRulesPanel = lazy(() => import('./autonomy/AutonomyRulesPanel.jsx'));
const PiMcpManagementPanel = lazy(() => import('./PiMcpManagementPanel'));
const CodeAgentsPanel = lazy(() => import('./CodeAgentsPanel'));
const ConnectorDiagnosticsPanel = lazy(() => import('./ConnectorDiagnosticsPanel'));
const FeishuSettingsPanel = lazy(() => import('./FeishuSettingsPanel'));
const TelegramSettingsPanel = lazy(() => import('./TelegramSettingsPanel'));
const GitHubSettingsPanel = lazy(() => import('./GitHubSettingsPanel'));
const PreferencesTab = lazy(() => import('./PreferencesTab'));
const RuntimeStatusPanel = lazy(() => import('./RuntimeStatusPanel'));

function SectionLoading() {
  const { t } = useI18n();
  return <PanelLoader label={t('app.loadingPage')} />;
}

export default function SettingsTabContent({ activeTab, advancedSection, navigateTo, onAdvancedSectionChange, theme, toggleTheme }) {
  return (
    <Suspense fallback={<SectionLoading />}>
      {activeTab === 'mobile' && <MobilePairingPanel />}
      {activeTab === 'general' && <Projects />}
      {activeTab === 'general' && <RemoteNodesPanel />}
      {activeTab === 'ai' && <AiConnectionsTab />}
      {activeTab === 'plugins' && <SourcePluginsPanel />}
      {activeTab === 'notifications' && <NotificationsTab />}
      {activeTab === 'preferences' && <PreferencesTab theme={theme} toggleTheme={toggleTheme} />}
      {activeTab === 'advanced' && (
        <AdvancedSettingsTab
          navigateTo={navigateTo}
          onSectionChange={onAdvancedSectionChange}
          section={advancedSection}
        />
      )}
    </Suspense>
  );
}

// 编程工具与玄武助手的连接。Soul 在「你与 Pi」；原始记忆、导入、分拣排查与放权规则在 高级。
function AiConnectionsTab() {
  return (
    <div className="settings-ai-page">
      <CodeAgentsPanel />
      <PiAgentSettingsPanel />
      <WebSearchSettingsPanel />
      <VoiceSettingsPanel />
    </div>
  );
}

function NotificationsTab() {
  return (
    <div className="settings-notifications-page">
      <NotificationSettingsPanel />
      <DesktopNoticesPanel />
      <ContactScheduleSettingsPanel />
      <h3 className="settings-subsection-title">{tx('s.AssistantSettingsSections.1')}</h3>
      <IntegrationsSettingsTab />
    </div>
  );
}

function IntegrationsSettingsTab() {
  const [channel, setChannel] = useState(() => integrationChannelFromHash(globalThis.location?.hash));
  const [visitedChannels, setVisitedChannels] = useState(() => channel ? [channel] : []);
  const [connectors, setConnectors] = useState([]);
  const [channels, setChannels] = useState([]);
  useEffect(() => {
    const syncChannel = () => setChannel(integrationChannelFromHash(globalThis.location?.hash));
    window.addEventListener('hashchange', syncChannel);
    window.addEventListener('popstate', syncChannel);
    return () => {
      window.removeEventListener('hashchange', syncChannel);
      window.removeEventListener('popstate', syncChannel);
    };
  }, []);
  useEffect(() => {
    if (channel) setVisitedChannels(visited => visited.includes(channel) ? visited : [...visited, channel]);
    let active = true;
    loadConnectionStatus(connectorsApi, data => active && setConnectors(data), data => active && setChannels(data));
    return () => { active = false; };
  }, [channel]);
  const selectChannel = useCallback(nextChannel => {
    setChannel(nextChannel);
    const url = new URL(window.location.href);
    const [path, query] = url.hash.split('?');
    const params = new URLSearchParams(query);
    if (nextChannel) params.set('channel', nextChannel);
    else params.delete('channel');
    url.hash = `${path}?${params}`;
    window.history.replaceState(null, '', url);
  }, []);
  const closeDrawer = useCallback(() => selectChannel(''), [selectChannel]);
  const title = channel === 'feishu' ? (tx('s.AssistantSettingsSections.2')) : channel === 'telegram' ? 'Telegram' : 'GitHub';
  return (
    <div className="settings-integrations-page">
      <IntegrationConnectionList channels={channels} connectors={connectors} onConfigure={selectChannel} />
      <a href="#/settings?section=advanced:diagnostics">{tx('s.AssistantSettingsSections.3')}</a>
      <IntegrationSettingsDrawer onClose={closeDrawer} open={Boolean(channel)} title={title}>
        <Suspense fallback={<SectionLoading />}>
          {visitedChannels.includes('github') && <div hidden={channel !== 'github'}><GitHubSettingsPanel /></div>}
          {visitedChannels.includes('feishu') && <div hidden={channel !== 'feishu'}><FeishuSettingsPanel /></div>}
          {visitedChannels.includes('telegram') && <div hidden={channel !== 'telegram'}><TelegramSettingsPanel /></div>}
        </Suspense>
      </IntegrationSettingsDrawer>
    </div>
  );
}

// “高级”是一个页面：各节默认折叠，首次展开才挂载（很多面板挂载即发请求）；
// 展开过的节收起后保留挂载，草稿不丢；深链只展开并定位目标节。
function AdvancedSettingsTab({ navigateTo, onSectionChange, section }) {
  const { language } = useI18n();
  const [visited, setVisited] = useState(() => new Set(section ? [section] : []));
  const sectionRefs = useRef({});

  useEffect(() => {
    if (!section) return;
    setVisited(current => current.has(section) ? current : new Set([...current, section]));
    const element = sectionRefs.current[section];
    if (element) {
      element.open = true;
      element.scrollIntoView?.({ block: 'start' });
    }
  }, [section]);

  const content = {
    diagnostics: <AdvancedDiagnostics />,
    security: <><PermissionsSettingsPanel navigateTo={navigateTo} /><SourcePoliciesPanel /></>,
    skills: <><SkillsRuntimePanel /><PiMcpManagementPanel embedded /></>,
    presets: <ExecutionPresetsPanel />,
    activity: <ActivityTimelinePanel navigateTo={navigateTo} />,
    memory: <PiMemoryPanel navigateTo={navigateTo} onOpenImport={() => onSectionChange?.('memory-import')} />,
    'memory-import': <MemoryImportPanel />,
    triage: <TriageDebugPanel />,
    autonomy: <AutonomyRulesPanel />,
  };

  return (
    <div className="settings-advanced-sections">
      {SETTINGS_ADVANCED_SECTIONS.map(({ id }) => {
        const copy = advancedSectionCopy(id, language);
        return (
          <details
            className="settings-disclosure"
            id={`settings-advanced-${id}`}
            key={id}
            onToggle={(event) => {
              if (!event.currentTarget.open) return;
              setVisited(current => current.has(id) ? current : new Set([...current, id]));
              if (id !== section) onSectionChange?.(id);
            }}
            ref={element => { sectionRefs.current[id] = element; }}
          >
            <summary><strong>{copy.title}</strong><span>{copy.hint}</span></summary>
            {visited.has(id) ? <div className="settings-disclosure-content settings-advanced-body">
              <Suspense fallback={<SectionLoading />}>{content[id]}</Suspense>
            </div> : null}
          </details>
        );
      })}
    </div>
  );
}

function AdvancedDiagnostics() {
  const { t } = useI18n();
  return (
    <>
      <RuntimeStatusPanel />
      <ConnectorDiagnosticsPanel />
      <RunnerSettingsPanel />
      <RemoteAccessTokenPanel />
      <section className="glass-card settings-advanced-danger-zone">
        <div>
          <h2>{t('settings.serviceLifecycle')}</h2>
          <p>{t('settings.restartDescription')}</p>
        </div>
        <RestartAction />
      </section>
    </>
  );
}
