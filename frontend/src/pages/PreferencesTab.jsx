import { useState } from 'react';
import ReleaseUpdatePanel from './ReleaseUpdatePanel';
import ChatLanguageModeCard from './ChatLanguageModeCard.jsx';
import TimeZoneCard from './TimeZoneCard.jsx';
import SoulSettingsPanel from './soul/SoulSettingsPanel.jsx';
import { Languages, Moon, Sun } from 'lucide-react';
import { useI18n } from '../i18n/context.js';
import { translate } from '../i18n/translations.js';
import { message } from '../store/toastStore.js';
import { APP_VERSION } from '../version.js';
import { tx } from '../i18n/tx.js';

export default function PreferencesTab({ theme, toggleTheme }) {
  return (
    <div className="settings-preferences">
      <SoulSettingsPanel />
      <LanguageCard />
      <ChatLanguageModeCard />
      <TimeZoneCard />
      <ThemeCard theme={theme} toggleTheme={toggleTheme} />
      <ReleaseUpdatePanel />
    </div>
  );
}

function LanguageCard() {
  const { changeLanguage, language, t } = useI18n();
  const [saving, setSaving] = useState(false);
  const selectLanguage = async (next) => {
    if (saving || next === language) return;
    setSaving(true);
    try {
      await changeLanguage(next);
      message.success(translate(next, 'settings.languageSaved'));
    } catch (error) {
      message.error(error?.message || t('settings.languageSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-language-bar" title={t('settings.languageDescription')}>
      <div className="settings-language-label">
        <Languages aria-hidden="true" size={15} />
        <div>
          <strong>{t('settings.languageTitle')}</strong>
          <p>{tx('s.PreferencesTab.1')}</p>
        </div>
        {saving ? <span>{t('settings.languageSaving')}</span> : null}
      </div>
      <div className="settings-language-options" role="group" aria-label={t('settings.languageTitle')}>
        <button aria-pressed={language === 'zh-CN'} className={language === 'zh-CN' ? 'active' : ''} disabled={saving} onClick={() => selectLanguage('zh-CN')} type="button">
          {t('settings.chinese')}
        </button>
        <button aria-pressed={language === 'en-US'} className={language === 'en-US' ? 'active' : ''} disabled={saving} onClick={() => selectLanguage('en-US')} type="button">
          {t('settings.english')}
        </button>
      </div>
      <div className="settings-version-inline">
        <span>{t('settings.version')}</span>
        <strong>{APP_VERSION}</strong>
      </div>
    </section>
  );
}

// 与侧栏底部的切换按钮是同一个开关，这里只是便于查找。
function ThemeCard({ theme, toggleTheme }) {
  const { t } = useI18n();
  return (
    <section className="settings-language-bar">
      <div className="settings-language-label">
        {theme === 'dark' ? <Moon aria-hidden="true" size={15} /> : <Sun aria-hidden="true" size={15} />}
        <div>
          <strong>{tx('s.PreferencesTab.2')}</strong>
          <p>{tx('s.PreferencesTab.3')}</p>
        </div>
      </div>
      <div className="settings-language-options" role="group" aria-label={tx('s.PreferencesTab.2')}>
        <button aria-pressed={theme !== 'dark'} className={theme !== 'dark' ? 'active' : ''} disabled={!toggleTheme} onClick={() => theme === 'dark' && toggleTheme?.()} type="button">
          {t('sidebar.lightTheme')}
        </button>
        <button aria-pressed={theme === 'dark'} className={theme === 'dark' ? 'active' : ''} disabled={!toggleTheme} onClick={() => theme !== 'dark' && toggleTheme?.()} type="button">
          {t('sidebar.darkTheme')}
        </button>
      </div>
    </section>
  );
}
