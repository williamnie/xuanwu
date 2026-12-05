import { useAppNavigation } from './useAppNavigation.js';
import { useMobileSidebar } from './useMobileSidebar.js';
import { useAppReconciliation } from './useAppReconciliation.js';

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';

import { assistantModuleForPage, isAssistantModulePage, productNavPageForRoute } from './pages/assistantModules';
import AppSidebar from './components/AppSidebar';
import GuardianAlertBanner from './components/GuardianAlertBanner';
import ReleaseUpdateDialog from './components/ReleaseUpdateDialog';
import TurtleLoader from './components/TurtleLoader';
import { selectBackendOnline, selectLoading, useDataStore } from './store/dataStore';

import { useOnboardingGate } from './pages/onboarding/useOnboardingGate.js';
import OnboardingReturnBar from './pages/onboarding/OnboardingReturnBar.jsx';
import { clearOnboardingReturn, readOnboardingReturn, rememberOnboardingReturn, returnStepForSection } from './pages/onboarding/onboardingReturn.js';
import { assistantApi } from './api/assistant.js';
import { createFirstDeliveryConnectionCheck } from './pages/command-center/firstDeliverySetup.js';
import { Menu } from 'lucide-react';
import ToastContainer from './components/ToastContainer';

import AuthGate from './components/AuthGate';

import { watchCanonicalAppHash } from './appRouteCanonicalization.js';
import './App.css';
import './GeekWorkbench.css';
import './GeekWorkbenchPages.css';
import './components/Metadata.css';
import { useI18n } from './i18n/context.js';
import { tx } from './i18n/tx.js';

// 页面仅在用户实际访问时下载，避免 Dashboard 首屏载入编辑器和会话历史等重型依赖。
const Dashboard = lazy(() => import('./pages/Dashboard'));
const MattersPage = lazy(() => import('./pages/matters/MattersPage.jsx'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Messages = lazy(() => import('./pages/messages/Messages.jsx'));
const WorkBoard = lazy(() => import('./pages/WorkBoard'));
const TaskSubviewTabs = lazy(() => import('./pages/work/TaskSubviewTabs.jsx'));
const ExternalAgentSession = lazy(() => import('./pages/external-sessions/ExternalAgentSession.jsx'));
const Runs = lazy(() => import('./pages/Runs'));
const Handoffs = lazy(() => import('./pages/Handoffs'));
const PiChat = lazy(() => import('./pages/PiChat'));
const GlobalAskComposer = lazy(() => import('./components/GlobalAskComposer'));
const Automations = lazy(() => import('./pages/Automations'));
const Settings = lazy(() => import('./pages/Settings'));
const Assistant = lazy(() => import('./pages/assistant/Assistant.jsx'));
const PersonalOnboarding = lazy(() => import('./pages/onboarding/PersonalOnboarding.jsx'));

const MOBILE_PAGE_TITLE_KEYS = {
  'ask-xuanwu': 'nav.askXuanwu', matters: 'nav.matters', messages: 'nav.messages', assistant: 'nav.assistant', automations: 'nav.automations',
  'inbox': 'nav.commandCenter', analytics: 'nav.analytics', runs: 'nav.runs', settings: 'nav.settings', tasks: 'nav.work',
};

function PageLoadingFallback() {
  const { t } = useI18n();
  return (
    <div className="app-loading-stage" role="status" aria-live="polite">
      <TurtleLoader label={t('app.loadingPage')} />
    </div>
  );
}

export default function App() {
  const { refreshLanguage, t } = useI18n();
  const [pagePending, startPageTransition] = useTransition();
  const mainContentRef = useRef(null);
  const { isMobileViewport, mobileSidebarOpen, setMobileSidebarOpen, mobileMenuButtonRef, sidebarRef, closeMobileSidebar, openMobileSidebar } = useMobileSidebar();
  const { appState, setAuthReady, setFilterProject, setTaskSource, setTaskScope,
    setTheme, toggleSidebar, navigateTo, navigateToSettingsSection, navigateToAssistantSection, setPageContext,
    openSupervisorConversation, rememberPiConversation } = useAppNavigation({ startPageTransition, setMobileSidebarOpen });
  const [checkFirstDeliveryConnection] = useState(() => createFirstDeliveryConnectionCheck(assistantApi));
  useLayoutEffect(() => watchCanonicalAppHash(), []);

  const backendOnline = useDataStore(selectBackendOnline);
  const loading = useDataStore(selectLoading);
  const onboarding = useOnboardingGate({ authReady: appState.authReady, backendOnline });

  useAppReconciliation({ authReady: appState.authReady, currentPage: appState.currentPage });

  const {
    currentPage,
    selectedWorkId,
    selectedRunId,
    selectedSessionId,
    selectedExternalSessionId,
    selectedHandoffId,
    selectedPiConversationId,
    settingsSection,
    taskScope,
    taskSource,
    pageContext,
    filterProject,
    theme,
    sidebarCollapsed,
    authReady,
  } = appState;

  // 目标页面提交后回到页首，避免继承上一页的长内容滚动位置。
  useLayoutEffect(() => {
    if (mainContentRef.current) mainContentRef.current.scrollTop = 0;
  }, [currentPage]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('codex-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!authReady) return;
    refreshLanguage().catch(() => {});
  }, [authReady, refreshLanguage]);

  const toggleTheme = () => {
    setTheme(prev => prev === 'dark' ? 'light' : 'dark');
  };

  const exitOnboarding = (page = 'inbox', section = '') => {
    onboarding.close();
    if (page === 'settings') {
      // 临时去设置：设置页挂回程条，回到待我处理时接着打开上手（personal-agent-experience 10.2）。
      rememberOnboardingReturn(returnStepForSection(section));
      navigateTo('settings', null, '', '', { settingsSection: section || 'preferences' });
    } else {
      clearOnboardingReturn();
      navigateTo(page);
    }
  };
  const refreshOnboarding = onboarding.refresh;
  const resumeOnboarding = useCallback(() => {
    clearOnboardingReturn();
    void refreshOnboarding().then(() => navigateTo('onboarding'));
  }, [navigateTo, refreshOnboarding]);

  // 从上手临时去了设置、又回到待我处理：自动接着打开上手，不再只靠一行提示。
  useEffect(() => {
    if (currentPage === 'inbox' && readOnboardingReturn()) resumeOnboarding();
  }, [currentPage, resumeOnboarding]);

  const assistantModule = assistantModuleForPage(currentPage);
  const mobileNavPage = productNavPageForRoute(currentPage);
  const mobilePageTitle = t(MOBILE_PAGE_TITLE_KEYS[mobileNavPage] || 'nav.commandCenter');

  if (!authReady) {
    return (
      <>
        <ToastContainer />
        <AuthGate onUnlock={setAuthReady} />
      </>
    );
  }

  if (onboarding.view && (onboarding.open || currentPage === 'onboarding')) {
    return (
      <>
        <ToastContainer />
        <Suspense fallback={<PageLoadingFallback />}>
          <PersonalOnboarding
            checkSavedConnection={checkFirstDeliveryConnection}
            initialView={onboarding.view}
            onExit={exitOnboarding}
            theme={theme}
            toggleTheme={toggleTheme}
          />
        </Suspense>
      </>
    );
  }

  return (
    <div className={`app-container ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${mobileSidebarOpen ? 'mobile-sidebar-open' : ''} ${currentPage === 'runs' || currentPage === 'ask-xuanwu' ? 'in-sessions-page' : ''} ${currentPage === 'runs' ? 'runs-page' : ''} ${currentPage === 'ask-xuanwu' ? 'ask-xuanwu-page' : ''}`}>
      <ToastContainer />
      <ReleaseUpdateDialog onOpenSettings={() => navigateTo('settings', null, '', '', { settingsSection: 'preferences' })} />
      <header className="mobile-app-header" inert={mobileSidebarOpen ? true : undefined}>
        <button
          aria-controls="app-sidebar"
          aria-expanded={mobileSidebarOpen}
          aria-label={t('sidebar.expand')}
          className="mobile-sidebar-menu-btn"
          onClick={openMobileSidebar}
          ref={mobileMenuButtonRef}
          type="button"
        >
          <Menu aria-hidden="true" size={16} />
        </button>
        <span className="mobile-app-header-title">{mobilePageTitle}</span>
        <span aria-hidden="true" className="mobile-app-header-spacer" />
      </header>
      {mobileSidebarOpen ? (
        <div
          aria-hidden="true"
          className="mobile-sidebar-backdrop"
          onClick={closeMobileSidebar}
        />
      ) : null}
      {sidebarCollapsed && (
        <button
          className="sidebar-expand-btn animate-fade-in"
          onClick={toggleSidebar}
          title={t('sidebar.expand')}
        >
          <Menu size={16} />
        </button>
      )}

      <AppSidebar
        currentPage={currentPage}
        navigateTo={navigateTo}
        theme={theme}
        toggleTheme={toggleTheme}
        toggleSidebar={toggleSidebar}
        isMobileViewport={isMobileViewport}
        mobileSidebarOpen={mobileSidebarOpen}
        onMobileClose={closeMobileSidebar}
        sidebarRef={sidebarRef}
      />

      {/* 右侧主工作区 */}
      <main className="main-content" ref={mainContentRef} aria-busy={pagePending} inert={isMobileViewport && mobileSidebarOpen ? true : undefined}>
        {pagePending ? <span className="page-navigation-status" role="status">{tx('s.App.1')}</span> : null}
        <GuardianAlertBanner />
        {loading ? (
          <div className="app-loading-stage">
            <TurtleLoader label={t('app.wakingWorkbench')} />
          </div>
        ) : (
          <Suspense fallback={<PageLoadingFallback />}>
            {currentPage === 'inbox' ? (
              <Dashboard navigateTo={navigateTo} />
            ) : currentPage === 'matters' ? (
              <MattersPage navigateTo={navigateTo} />
            ) : currentPage === 'analytics' ? (
              <Analytics />
            ) : currentPage === 'messages' ? <Messages navigateTo={navigateTo} /> : currentPage === 'assistant' ? (
              <Assistant initialSection={settingsSection || 'projects'} navigateTo={navigateTo} onSectionChange={navigateToAssistantSection} />
            ) : currentPage === 'tasks' ? (
              <WorkBoard
                filterProject={filterProject}
                onProjectChange={setFilterProject}
                navigateTo={navigateTo}
                onPageContextChange={setPageContext}
                selectedHandoffId={selectedHandoffId}
                selectedRunId={selectedRunId}
                selectedWorkId={selectedWorkId}
                taskScope={taskScope}
                taskSource={taskSource}
                onSourceChange={setTaskSource}
                onScopeChange={setTaskScope}
              />
            ) : currentPage === 'handoffs' ? (
              <Handoffs selectedHandoffId={selectedHandoffId} />
            ) : currentPage === 'runs' && selectedExternalSessionId ? (
              <ExternalAgentSession key={selectedExternalSessionId} sessionId={selectedExternalSessionId} navigateTo={navigateTo} onPageContextChange={setPageContext} />
            ) : currentPage === 'runs' ? (
              <Runs
                navigateTo={navigateTo}
                onMobileSidebarAction={isMobileViewport ? closeMobileSidebar : undefined}
                onOpenRunList={isMobileViewport ? openMobileSidebar : sidebarCollapsed ? toggleSidebar : undefined}
                onPageContextChange={setPageContext}
                selectedRunId={selectedRunId}
                selectedSessionId={selectedSessionId}
              />
            ) : currentPage === 'ask-xuanwu' ? (
              <PiChat
                navigateTo={navigateTo}
                initialConversationId={selectedPiConversationId}
                onConversationChange={rememberPiConversation}
              />
            ) : isAssistantModulePage(currentPage) ? (
              <Settings initialTab={assistantModule?.tab} navigateTo={navigateTo} onSectionChange={navigateToSettingsSection} />
            ) : currentPage === 'automations' ? (
              <div className="automations-subview-shell">
                <TaskSubviewTabs active="automations" navigateTo={navigateTo} />
                <Automations />
              </div>
            ) : currentPage === 'settings' ? (
              <>
                <OnboardingReturnBar onReturn={resumeOnboarding} />
                <Settings initialTab={settingsSection || 'preferences'} navigateTo={navigateTo} onSectionChange={navigateToSettingsSection} theme={theme} toggleTheme={toggleTheme} />
              </>
            ) : (
              <PiChat navigateTo={navigateTo} initialConversationId={selectedPiConversationId} onConversationChange={rememberPiConversation} />
            )}
          </Suspense>
        )}
      </main>
      <Suspense fallback={null}>
        <GlobalAskComposer
          currentPage={currentPage}
          onConversationReady={openSupervisorConversation}
          onOpenAskXuanwu={() => navigateTo('ask-xuanwu')}
          pageContext={pageContext}
          selectedHandoffId={selectedHandoffId}
          selectedRunId={selectedRunId}
          selectedSessionId={selectedSessionId}
        />
      </Suspense>
    </div>
  );
}
