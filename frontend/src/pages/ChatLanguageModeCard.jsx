import { MessagesSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { i18nApi } from '../api/i18n.js';
import { message } from '../store/toastStore.js';
import { tx } from '../i18n/tx.js';

// TD-7：原 persona 的 language_mode 改为系统设置 chat.language_mode，由代码确定性执行，不写进 Soul。
export default function ChatLanguageModeCard() {
  const [mode, setMode] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    i18nApi.getLanguage().then(data => active && setMode(data?.chat_language_mode || 'system')).catch(() => active && setMode('system'));
    return () => { active = false; };
  }, []);

  const select = async (next) => {
    if (saving || next === mode) return;
    setSaving(true);
    try {
      setMode((await i18nApi.setChatLanguageMode(next))?.chat_language_mode || next);
      message.success(tx('s.ChatLanguageModeCard.1'));
    } catch (error) {
      message.error(error?.message || (tx('s.ChatLanguageModeCard.2')));
    } finally {
      setSaving(false);
    }
  };

  const options = [
    ['system', tx('s.ChatLanguageModeCard.3')],
    ['follow_user', tx('s.ChatLanguageModeCard.4')],
  ];
  return (
    <section className="settings-language-bar">
      <div className="settings-language-label">
        <MessagesSquare aria-hidden="true" size={15} />
        <div>
          <strong>{tx('s.ChatLanguageModeCard.5')}</strong>
          <p>{tx('s.ChatLanguageModeCard.6')}</p>
        </div>
        {saving ? <span>{tx('s.ChatLanguageModeCard.7')}</span> : null}
      </div>
      <div className="settings-language-options" role="group" aria-label={tx('s.ChatLanguageModeCard.5')}>
        {options.map(([value, label]) => (
          <button aria-pressed={mode === value} className={mode === value ? 'active' : ''} disabled={saving || !mode} key={value} onClick={() => select(value)} type="button">{label}</button>
        ))}
      </div>
    </section>
  );
}
