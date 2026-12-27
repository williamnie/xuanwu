/// <reference lib="dom" />
import { en } from "./en.ts";
import { zh } from "./zh.ts";
export { en, zh };

export type Language = "auto" | "zh" | "en";
export type Message = keyof typeof zh;
const storageKey = "lab-language";
const browser = () => typeof document === "undefined" ? "zh" : navigator.language;
export function resolveLanguage(choice: Language, browserLanguage: string) {
  return choice === "auto" ? (/^zh(?:-|$)/i.test(browserLanguage) ? "zh" : "en") : choice;
}
function readLanguage(): Language {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === "en" || value === "zh") return value;
  } catch { /* 访客窗口可能禁用存储 */ }
  return "auto";
}

export let preference = readLanguage();
let language = resolveLanguage(preference, browser());
export const currentLanguage = () => language;
export const locale = () => language === "zh" ? "zh-CN" : "en-US";
export const numberText = (value: number, options?: Intl.NumberFormatOptions) => value.toLocaleString(locale(), options);
export function usd(value: number) {
  const digits = value > 0 && value < 0.01 ? 4 : 2;
  const tiny = value > 0 && value < 0.0001;
  return (tiny ? "<" : "") + numberText(tiny ? 0.0001 : value, {
    style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
}

// 日期键是当地的日历日期，不能作为 UTC 时间戳解析。
export function calendarDate(day: string, year = true) {
  return new Date(day + "T12:00:00").toLocaleDateString(locale(), {
    year: year ? "numeric" : undefined, month: "short", day: "numeric",
  });
}

export function t(key: Message, ...values: (number | string)[]): string {
  const text = (language === "zh" ? zh : en)[key];
  return text.replace(/\{(\d+)\}/g, (_, index) => {
    const value = values[Number(index)];
    return typeof value === "number" ? numberText(value) : value;
  });
}

export const machineName = (name: string) => name === zh.localMachine ? t("localMachine") : name;

// 只登记与页面同寿命的固定控件。快照生成的内容由 render 按新语言重画。
const bindings = new Set<() => void>();
export function localize(update: () => void) {
  bindings.add(update);
  update();
}
export function setLanguage(value: Language) {
  preference = value;
  try { localStorage.setItem(storageKey, value); } catch { /* 本页仍然生效 */ }
  const next = resolveLanguage(value, browser());
  if (language === next) return;
  language = next;
  for (const update of bindings) update();
}
