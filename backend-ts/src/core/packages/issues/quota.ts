import { chinese, fixed, progressText } from "../../words.ts";
import { naturalRetryTime } from "../../../pi/supervisor/providerErrorParserSupport.ts";
import { dayKey, hm, MINUTE } from "../../clock.ts";

export interface Wait { agent: string; until: number; known: number; probe: string | null }
export const nameOf = (agent: string) => agent === "codex" ? "Codex" : agent === "claude" ? "Claude" : agent;

export function waiting(wait: Wait, now: number, t = chinese): string {
  const name = nameOf(wait.agent);
  if (wait.probe) return t("正在试 {0} 的额度有没有恢复", name);
  const time = dayKey(wait.until) === dayKey(now) ? hm(wait.until) : `${dayKey(wait.until)} ${hm(wait.until)}`;
  return t("等 {0} 额度恢复，{1}", name, wait.known ? t("约 {0}", time) : t("每 30 分钟试一次"));
}

/** 只看执行者报的错。短时间请求太多、磁盘空间不足仍按原来的失败处理。 */
export function quota(raw: string, now: number): { at?: number } | undefined {
  if (!/usage[_ -]?limit|insufficient_quota|(?<!disk )quota (?:exceeded|exhausted)|hit your (?:(?:\d+[ -]hour|weekly|monthly) )?limit|(?:额度|用量)(?:已经|已)?(?:用完|耗尽|不足|达到?上限)|达到.*用量上限/i.test(raw)) return;
  const at = reset(raw, now);
  return at && at > now && Number.isFinite(new Date(at).getTime()) ? { at } : {};
}

function reset(raw: string, now: number): number | undefined {
  const epoch = /\bresets?_?at["']?\s*[:=]\s*["']?(\d{10,13})\b/i.exec(raw)?.[1];
  if (epoch) return Number(epoch) * (epoch.length === 10 ? 1000 : 1);
  const iso = /\b(?:resets?_?at|retry_after_at)["']?\s*[:=]\s*["']?(\d{4}-\d{2}-\d{2}T[\d:.+Z-]+)/i.exec(raw)?.[1];
  if (iso) return Date.parse(iso);
  const seconds = /(?:resets_in_seconds|retry_after)["']?\s*[:=]\s*["']?(\d+)\b/i.exec(raw)?.[1];
  if (seconds) return now + Number(seconds) * 1000;
  const minutes = /(?:约\s*)?(\d{1,6})\s*分钟后/.exec(raw)?.[1];
  if (minutes) return now + Number(minutes) * MINUTE;
  // 只取剩余时间，别把 "5-hour limit" 当作还要等五小时。
  const duration = /(?:try again|retry|resets?) in\s+~?\s*\d+[\d\w. ]*/i.exec(raw)?.[0];
  const absolute = /(?:try again|retry|resets?) (?:at|on) (.+)$/im.exec(raw)?.[1];
  if (absolute) {
    const value = Date.parse(absolute.replace(/(\d)(?:st|nd|rd|th)\b/gi, "$1").replace(/\.$/, ""));
    if (Number.isFinite(value)) return value;
  }
  const parsed = duration || /resets?\s+\d+:\d+\s*(?:am|pm)\s*\(/i.test(raw) ? naturalRetryTime(duration ?? raw, new Date(now)) : undefined;
  if (parsed) return Date.parse(parsed);
  const clock = /(?:try again at|resets?(?: at)?|retry at)\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(raw);
  if (!clock || Number(clock[2]) > 59 || Number(clock[1]) > (clock[3] ? 12 : 23)) return;
  const hour = clock[3] ? Number(clock[1]) % 12 + (clock[3].toLowerCase() === "pm" ? 12 : 0) : Number(clock[1]);
  const date = new Date(now);
  date.setHours(hour, Number(clock[2]), 0, 0);
  if (date.getTime() < now) date.setDate(date.getDate() + 1);
  return date.getTime();
}

/** 给看板和手机重画等待原因。模型仍按原来的记录判断。 */
export function ownerReason(one: { status: string; waiting: string; assigned?: string | null }, text: string, t: typeof chinese, waits: () => Wait[], now: number) {
  if (t === chinese || !text) return text;
  if (one.status === "queued" && one.waiting) {
    const wait = waits().find(item => item.agent === one.assigned);
    if (wait && (text.startsWith("正在试 ") || text.startsWith("等 " + nameOf(wait.agent) + " 额度恢复"))) return waiting(wait, now, t);
  }
  return one.status === "doing" ? progressText(t, text) : fixed(t, text);
}
