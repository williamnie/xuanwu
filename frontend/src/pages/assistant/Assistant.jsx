import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import PiMemoryPanel from '../PiMemoryPanel';
import MemoryImportPanel from '../memory/MemoryImportPanel.jsx';
import TriageDebugPanel from '../triage-debug/TriageDebugPanel.jsx';
import SoulSettingsPanel from '../soul/SoulSettingsPanel.jsx';
import AutonomyRulesPanel from '../autonomy/AutonomyRulesPanel.jsx';
import CirclePeoplePanel from '../circle/CirclePeoplePanel.jsx';
import CircleProjectsPanel from '../circle/CircleProjectsPanel.jsx';
import { useI18n } from '../../i18n/context.js';
import { ASSISTANT_GROUPS, ASSISTANT_SECTIONS, assistantSectionCopy, resolveAssistantSection } from './assistantNavigation.js';
import '../Settings.css';

// 版式沿用设置页（左侧目录 + 右侧分区），不新增样式；每个分区独立挂载，切换即卸载。
export default function Assistant({ initialSection = 'projects', navigateTo, onSectionChange }) {
  const { language } = useI18n();
  const locale = language === 'en-US' ? 'en-US' : 'zh-CN';
  const [section, setSection] = useState(() => resolveAssistantSection(initialSection));
  const contentRef = useRef(null);

  useEffect(() => { setSection(resolveAssistantSection(initialSection)); }, [initialSection]);
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [section]);

  const change = next => {
    const id = resolveAssistantSection(next);
    setSection(id);
    onSectionChange?.(id);
  };
  const copy = assistantSectionCopy(section, locale);
  const label = locale === 'en-US' ? 'Circle sections' : '圈子目录';
  return (
    <div className="settings-page bg-grid-tech">
      <header className="settings-header">
        <div className="settings-title-row">
          <div>
            <div className="settings-eyebrow">06 CIRCLE · [PI: PEOPLE & PROJECTS]</div>
            <h1>{locale === 'en-US' ? 'Circle' : '圈子'}</h1>
          </div>
        </div>
      </header>
      <div className="settings-workspace">
        <nav className="settings-directory" aria-label={label}>
          {ASSISTANT_GROUPS.map(group => (
            <div className="settings-directory-group" key={group.id}>
              <h2>{group.label[locale]}</h2>
              {ASSISTANT_SECTIONS.filter(item => item.group === group.id).map(({ id }) => {
                const item = assistantSectionCopy(id, locale);
                return (
                  <button
                    aria-current={section === id ? 'page' : undefined}
                    className={`settings-directory-link${section === id ? ' active' : ''}`}
                    key={id}
                    onClick={() => change(id)}
                    type="button"
                  >
                    <span>{item.title}</span>
                    <small>{item.hint}</small>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <label className="settings-mobile-directory">
          <span className="ds-mono-label">{label}</span>
          <select value={section} onChange={event => change(event.target.value)}>
            {ASSISTANT_SECTIONS.map(({ id }) => <option key={id} value={id}>{assistantSectionCopy(id, locale).title}</option>)}
          </select>
        </label>
        <section className="settings-tab-content" aria-labelledby="assistant-section-title" ref={contentRef}>
          <header className="settings-section-intro">
            <h2 id="assistant-section-title">{copy.title}</h2>
            <p>{copy.description}</p>
          </header>
          {section === 'memory' && <PiMemoryPanel navigateTo={navigateTo} onOpenImport={() => change('import')} />}
          {section === 'import' && <MemoryImportPanel />}
          {section === 'projects' && <CircleProjectsPanel />}
          {section === 'people' && <CirclePeoplePanel />}
          {section === 'triage' && <TriageDebugPanel />}
          {section === 'soul' && <SoulSettingsPanel />}
          {section === 'autonomy' && <AutonomyRulesPanel />}
        </section>
      </div>
    </div>
  );
}
