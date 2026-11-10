import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import SettingsTabContent from './AssistantSettingsSections';
import { SettingsHeader, SettingsNavigation, SettingsSectionIntro } from './SettingsChrome';
import { resolveSettingsRoute, settingsRouteId } from './settingsNavigation';
import './Settings.css';

export default function Settings({ initialTab = 'preferences', navigateTo, onSectionChange, pageTitle, theme, toggleTheme }) {
  const [route, setRoute] = useState(() => resolveSettingsRoute(initialTab));
  const contentRef = useRef(null);

  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [route.tab]);

  useEffect(() => {
    setRoute(resolveSettingsRoute(initialTab));
  }, [initialTab]);

  const handleRouteChange = (nextRoute) => {
    setRoute(nextRoute);
    onSectionChange?.(settingsRouteId(nextRoute));
  };

  return (
    <div className="settings-page bg-grid-tech">
      <SettingsHeader title={pageTitle} />
      <div className="settings-workspace">
        <SettingsNavigation onRouteChange={handleRouteChange} route={route} />
        <section className="settings-tab-content" aria-labelledby="settings-section-title" ref={contentRef}>
          <SettingsSectionIntro route={route} />
          <SettingsTabContent
            activeTab={route.tab}
            advancedSection={route.section}
            navigateTo={navigateTo}
            onAdvancedSectionChange={section => handleRouteChange({ tab: 'advanced', section })}
            theme={theme}
            toggleTheme={toggleTheme}
          />
        </section>
      </div>
    </div>
  );
}
