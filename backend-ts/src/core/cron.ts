import { DAY, MINUTE } from "./clock.ts";
import { Refused } from "./turn.ts";

/**
 * 标准五段 cron：分 时 日 月 周，按这台机器的当地时间。
 * 认 *、列表、区间、步长、英文月份和星期、7 当周日，还有 @daily 这类简写。几号和周几都写了，按标准碰上哪个都算。
 */
const HOUR = 60 * MINUTE;
const MIN_GAP = 10;
const SHORT: Record<string, string> = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

interface Field { set: Set<number>; star: boolean; all: boolean }
interface Cron { minute: Field; hour: Field; day: Field; month: Field; week: Field }

function field(name: string, text: string, min: number, max: number, names: string[] = [], blank = false): Field {
  const wrong = () => new Refused(`cron 的${name}看不懂：${text}，要在 ${min} 到 ${max} 之间，区间从小到大写`);
  if (blank && text === "?") text = "*";
  const number = (one: string) => {
    const named = names.findIndex(item => item.toLowerCase() === one.toLowerCase());
    const value = named >= 0 ? named + 1 : /^\d+$/.test(one) ? Number(one) : NaN;
    if (!(value >= min && value <= max)) throw wrong();
    return value;
  };
  const set = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|[a-z\d]+(?:-[a-z\d]+)?)(?:\/(\d+))?$/i.exec(part);
    if (!match || match[2] && !Number(match[2])) throw wrong();
    const [from, to] = match[1] === "*" ? [min, max] : match[1].split("-").map(number);
    const last = to ?? (match[2] ? max : from); // 5/20 就是从 5 开始每隔 20
    if (from > last) throw wrong();
    for (let value = from; value <= last; value += Number(match[2] ?? 1)) set.add(value);
  }
  return { set, star: text.startsWith("*"), all: set.size === max - min + 1 };
}

function parse(cron: string): Cron {
  const parts = cron.split(" ");
  if (parts.length !== 5) throw new Refused(`cron 要写成五段“分 时 日 月 周”，例如 0 9 * * 1-5 是周一到周五九点。收到的是：${cron}`);
  const week = field("周几", parts[4], 0, 7, WEEK, true);
  if (week.set.delete(0)) week.set.add(7);
  return {
    minute: field("分钟", parts[0], 0, 59), hour: field("小时", parts[1], 0, 23),
    day: field("几号", parts[2], 1, 31, [], true), month: field("月份", parts[3], 1, 12, MONTHS), week: { ...week, all: week.set.size === 7 },
  };
}

/** 检查一遍，返回整理好的五段写法；不对就说清楚哪里不对。 */
export function cronOf(text: string): string {
  const tidy = text.trim().replace(/\s+/g, " "), cron = SHORT[tidy.toLowerCase()] ?? tidy;
  const { minute, hour } = parse(cron);
  const minutes = sorted(minute.set), wraps = [...hour.set].some(value => hour.set.has((value + 1) % 24));
  if (minutes.some((value, i) => i > 0 && value - minutes[i - 1] < MIN_GAP) || wraps && minutes[0] + 60 - minutes.at(-1)! < MIN_GAP) throw new Refused(`两次至少隔 ${MIN_GAP} 分钟，“${cron}”太密了`);
  if (nextCron(cron, Date.now()) === undefined) throw new Refused(`“${cron}”永远等不到，没有这一天`);
  return cron;
}

/** after 之后的下一次。 */
export function nextCron(text: string, after: number): number | undefined {
  const cron = parse(text), either = !cron.day.star && !cron.week.star;
  const end = after + 41 * 366 * DAY; // 2 月 29 号又限定周几，最久隔四十年
  for (let at = Math.floor(after / MINUTE) * MINUTE + MINUTE; at < end;) {
    const d = new Date(at), [y, m, date, h] = [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()];
    if (!cron.month.set.has(m + 1)) { at = Math.max(at + MINUTE, new Date(y, m + 1, 1).getTime()); continue; }
    const day = cron.day.set.has(date), week = cron.week.set.has(d.getDay() || 7);
    if (!(either ? day || week : day && week)) { at = Math.max(at + MINUTE, new Date(y, m, date + 1).getTime()); continue; }
    // 拨夏令时后的头一个小时：写死了钟点的，跳过的那个钟点顺延到这时，重复的那个钟点不再响。按小时走的不受影响。
    const moved = cron.hour.star ? 0 : new Date(at - HOUR).getTimezoneOffset() - d.getTimezoneOffset();
    if (!(moved < 0 ? false : cron.hour.set.has(h) || moved > 0 && cron.hour.set.has((h + 23) % 24))) { at += (60 - d.getMinutes()) * MINUTE; continue; }
    if (cron.minute.set.has(d.getMinutes())) return at;
    at += MINUTE;
  }
  return undefined;
}

const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
/** 连着三个以上的写成一段。 */
function runs(set: Set<number>, name: (value: number) => string, to: string, comma: string): string {
  const parts: string[] = [], list = sorted(set);
  for (let i = 0; i < list.length;) {
    let j = i;
    while (list[j + 1] === list[j] + 1) j++;
    if (j - i >= 2) parts.push(`${name(list[i])}${to}${name(list[j])}`); else for (let k = i; k <= j; k++) parts.push(name(list[k]));
    i = j + 1;
  }
  return parts.join(comma);
}
/** 从 0 开始均匀地隔，绕一圈也对得上，才能说成“每隔几”。 */
function step({ set }: Field, size: number): number {
  const list = sorted(set), gap = size / list.length;
  return list.length > 1 && list.every((value, i) => value === i * gap) ? gap : 0;
}

/** 给人看的说法：周一到周五 09:00。 */
export function cronText(text: string, language: "zh" | "en"): string {
  const cron = parse(text), zh = language === "zh";
  const say = (set: Set<number>, name: (value: number) => string = String) => runs(set, name, zh ? " 到 " : "–", zh ? "、" : ", ");
  const pad = (value: number) => String(value).padStart(2, "0");

  const either = !cron.day.star && !cron.week.star, any = either && (cron.day.all || cron.week.all);
  const week = any || cron.week.all ? "" : zh ? runs(cron.week.set, value => `周${"一二三四五六日"[value - 1]}`, "到", "、") : say(cron.week.set, value => WEEK[value - 1]);
  const day = any || cron.day.all ? "" : say(cron.day.set);
  const month = cron.month.all ? "" : zh ? `${say(cron.month.set)} 月` : say(cron.month.set, value => MONTHS[value - 1]);
  let when: string;
  if (zh) {
    const date = day && (month ? `每年 ${month} ${day} 号` : `每月 ${day} 号`);
    when = date ? week ? `${date}${either ? "或" : "且是"}${week}` : date : month ? `每年 ${month}的${week || "每天"}` : week || "每天";
  } else {
    const date = day && `Day ${day} of ${month || "each month"}`;
    when = date ? week ? `${date}${either ? " or " : ", only if "}${week}` : date : month ? `${week || "Daily"} in ${month}` : week || "Daily";
  }

  const { minute, hour } = cron, everyDay = when === (zh ? "每天" : "Daily");
  if (!hour.all && minute.set.size * hour.set.size <= 6 && !(minute.set.size === 1 && step(hour, 24))) return `${when} ${sorted(hour.set).flatMap(h => sorted(minute.set).map(m => `${pad(h)}:${pad(m)}`)).join(zh ? "、" : ", ")}`;
  const minutes = step(minute, 60), hours = minute.set.size === 1 ? step(hour, 24) : 0, sharp = minute.set.size === 1 && minute.set.has(0);
  const past = zh ? sharp ? "整点" : `第 ${say(minute.set)} 分` : `at ${say(minute.set, value => `:${pad(value)}`)}`;
  const often = minutes ? zh ? `每 ${minutes} 分钟` : `every ${minutes} minutes` : past;
  const within = hour.all ? minutes ? "" : zh ? "每小时" : "every hour" : hours ? zh ? `每 ${hours} 小时` : `every ${hours} hours` : zh ? `${say(hour.set)} 点` : `hours ${say(hour.set)}`;
  const time = within ? zh ? `${within}，${often}` : `${within}${minutes ? "," : ""} ${often}` : often;
  if (everyDay && (hour.all || hours)) return time[0].toUpperCase() + time.slice(1);
  return `${when} ${time}`;
}
