import type { AppLanguage } from "./language.ts";
import { EN_TEXT, ZH_TEXT } from "./catalog.ts";

// 后端发给人看的文案（卡片、通知、简报、错误）按系统语言取词。
// 玄武是单用户应用，系统语言只有一个：打开数据库时读出来，用户改语言时更新。
let active: AppLanguage = "zh-CN";

const RESOURCES: Record<AppLanguage, Readonly<Record<string, string>>> = { "zh-CN": ZH_TEXT, "en-US": EN_TEXT };

export function setSystemLanguage(language: AppLanguage): void {
  active = language;
}

export function systemLanguage(): AppLanguage {
  return active;
}

/** 按当前系统语言取词；{name} 占位换成 variables.name。 */
export function bt(key: string, variables: Record<string, unknown> = {}): string {
  return translateText(active, key, variables);
}

export function translateText(language: AppLanguage, key: string, variables: Record<string, unknown> = {}): string {
  const template = RESOURCES[language][key] ?? ZH_TEXT[key] ?? key;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name: string) => String(variables[name] ?? `{${name}}`));
}

/** 在指定语言下求值（测试、或必须固定语言的场景）；结束后恢复。 */
export function withSystemLanguage<T>(language: AppLanguage, fn: () => T): T {
  const previous = active;
  active = language;
  try {
    return fn();
  } finally {
    active = previous;
  }
}

export function textKeys(language: AppLanguage): string[] {
  return Object.keys(RESOURCES[language]).sort();
}
