import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import CirclePeoplePanel from '../circle/CirclePeoplePanel.jsx';
import CircleProjectsPanel from '../circle/CircleProjectsPanel.jsx';
import { useI18n } from '../../i18n/context.js';
import { ASSISTANT_SECTIONS, assistantSectionCopy, resolveAssistantSection } from './assistantNavigation.js';
import '../Settings.css';

// 版式沿用设置页（左侧目录 + 右侧分区）；圈子只有项目和人两个分区，切换即卸载。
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
          <div className="settings-directory-group">
            {ASSISTANT_SECTIONS.map(({ id }) => {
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
          <p className="settings-directory-note">{locale === 'en-US' ? 'Raw memory, import, triage review, Soul and autonomy rules are in Settings.' : '原始记忆、导入、分拣排查、Soul 与放权规则在 设置 里。'}</p>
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
          {section === 'projects' && <CircleProjectsPanel />}
          {section === 'people' && <CirclePeoplePanel navigateTo={navigateTo} />}
        </section>
      </div>
    </div>
  );
}
