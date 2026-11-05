import { Globe } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.js';
import { message } from '../store/toastStore.js';

const COMMON_ZONES = ['Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Tokyo', 'Asia/Singapore', 'Europe/London', 'America/Los_Angeles', 'America/New_York', 'UTC'];

function zoneOptions(current) {
  let all;
  try { all = Intl.supportedValuesOf?.('timeZone') || []; } catch { all = []; }
  return [...new Set([current, ...COMMON_ZONES, ...all].filter(Boolean))];
}

// 用户时区：分拣、提醒、简报、作息、放权日上限和所有页面显示的时间都按它算（后端 pi.user_schedule.timezone）。
// 没选过时用服务器时区，这里明确告诉用户，而不是静默写死某个时区。
export default function TimeZoneCard() {
  const { changeTimeZone, language, timeZone } = useI18n();
  const english = language === 'en-US';
  const [saving, setSaving] = useState(false);
  const current = timeZone?.time_zone || '';
  const options = useMemo(() => zoneOptions(current), [current]);
  const select = async (next) => {
    if (saving || !next || (next === current && timeZone?.source === 'user')) return;
    setSaving(true);
    try {
      await changeTimeZone(next);
      message.success(english ? 'Time zone saved' : '时区已保存');
    } catch (error) {
      message.error(error?.message || (english ? 'Failed to save time zone' : '保存时区失败'));
    } finally {
      setSaving(false);
    }
  };
  const hint = timeZone?.source === 'user'
    ? (english ? 'Triage, reminders, briefs, work hours and every time shown here use it.' : '分拣、提醒、简报、作息和页面上显示的时间都按它算。')
    : (english ? `Not chosen yet: following the server (${current || 'unknown'}). Pick yours.` : `还没选：当前跟随服务器时区（${current || '未知'}），请选你所在的时区。`);
  return (
    <section className="settings-language-bar">
      <div className="settings-language-label">
        <Globe aria-hidden="true" size={15} />
        <div>
          <strong>{english ? 'Time zone' : '时区'}</strong>
          <p>{hint}</p>
        </div>
        {saving ? <span>{english ? 'Saving…' : '保存中…'}</span> : null}
      </div>
      <div className="settings-language-options">
        <select aria-label={english ? 'Time zone' : '时区'} className="form-control" disabled={saving || !current} onChange={event => select(event.target.value)} value={current}>
          {options.map(zone => <option key={zone} value={zone}>{zone}</option>)}
        </select>
      </div>
    </section>
  );
}
