import { MessagesSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { i18nApi } from '../api/i18n.js';
import { useI18n } from '../i18n/context.js';
import { message } from '../store/toastStore.js';

// TD-7：原 persona 的 language_mode 改为系统设置 chat.language_mode，由代码确定性执行，不写进 Soul。
export default function ChatLanguageModeCard() {
  const { language } = useI18n();
  const english = language === 'en-US';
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
      message.success(english ? 'Reply language saved' : '对话回复语言已保存');
    } catch (error) {
      message.error(error?.message || (english ? 'Failed to save reply language' : '保存对话回复语言失败'));
    } finally {
      setSaving(false);
    }
  };

  const options = [
    ['system', english ? 'Interface language' : '跟随界面语言'],
    ['follow_user', english ? 'My message' : '跟随我的消息'],
  ];
  return (
    <section className="settings-language-bar">
      <div className="settings-language-label">
        <MessagesSquare aria-hidden="true" size={15} />
        <div>
          <strong>{english ? 'Chat reply language' : '对话回复语言'}</strong>
          <p>{english ? 'Only chat replies; notifications and internal tasks always use the interface language.' : '只影响对话回复；通知和内部任务始终用界面语言。'}</p>
        </div>
        {saving ? <span>{english ? 'Saving…' : '保存中…'}</span> : null}
      </div>
      <div className="settings-language-options" role="group" aria-label={english ? 'Chat reply language' : '对话回复语言'}>
        {options.map(([value, label]) => (
          <button aria-pressed={mode === value} className={mode === value ? 'active' : ''} disabled={saving || !mode} key={value} onClick={() => select(value)} type="button">{label}</button>
        ))}
      </div>
    </section>
  );
}
