import type { Core } from "../core.ts";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatSettings } from "../packages/chat.ts";
import type { CoderSettings } from "../packages/coders.ts";
import type { FileRules } from "../packages/files.ts";
import { Refused } from "../turn.ts";
import type { ModelSettings } from "./models.ts";
import type { SearchChoice } from "./search.ts";

/** 目录下的 settings.json，随时改随时生效。 */
export interface Settings {
  language?: "en" | "zh";
  followBrowser?: boolean;
  dailyUsdAlert?: number;
  autoSpeak?: boolean;
  models?: Partial<ModelSettings>;
  search?: SearchChoice;
  files?: FileRules;
  /** 派活时先用谁、用哪个模型。不写就跟主人平时用的一样。 */
  code?: CoderSettings;
  /** 接哪些聊天软件。同一个号不能两个玄武一起收，开之前先停掉老的。 */
  chats?: Record<string, ChatSettings>;
  /** 别的插件开没开。不写就是开着。 */
  plugins?: Record<string, { on: boolean }>;
  /** 每台电脑同时最多几个代码活，不写是两个。 */
  parallel?: Record<string, number>;
}

/** 只有钉钉沿用老玄武的设置和会话。 */
export function inheritedDing(old?: { db: string }): Partial<ChatSettings> {
  if (!old || !existsSync(old.db)) return {};
  const db = new Database(old.db, { readonly: true });
  try {
    const row = db.query("select settings_json from source_plugins where id='dingtalk'").get() as { settings_json: string } | null;
    return { handover: old.db, set: JSON.parse(row?.settings_json ?? "{}") as ChatSettings["set"] };
  } catch { return {}; } finally { db.close(); }
}

export function settingsOf(dir: string): Settings {
  const file = join(dir, "settings.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Settings : {};
}

export function preferences(dir: string, configurable: boolean) {
  const keep = (change: Partial<Settings>) => {
    const file = join(dir, "settings.json");
    writeFileSync(`${file}.new`, JSON.stringify({ ...settingsOf(dir), ...change }, null, 1), { mode: 0o600 });
    renameSync(`${file}.new`, file);
  };
  // 必须在建库、创建登录目录之前判断。先领过网页一次性码也算新目录。
  const file = join(dir, "onboarding");
  let step: Step | undefined;
  if (configurable) {
    if (existsSync(file)) {
      const saved = readFileSync(file, "utf8");
      step = steps.find(one => one === saved);
    } else if (readdirSync(dir).every(name => [".DS_Store", ".xuanwu", "web-code.json"].includes(name))) {
      step = "models";
      writeFileSync(file, step, { mode: 0o600, flag: "wx" });
    }
  }
  // 第一步以两格模型设置落盘为准。普通设置也能接好模型，无须再写一次进度。
  // 旧版本如果在这两次写入之间中断，也能从配设备接着走。
  function currentStep() {
    if (step === "models") {
      const models = settingsOf(dir).models;
      if (models?.main?.provider && models.main.model && models.helper?.provider && models.helper.model) step = "devices";
    }
    return step;
  }
  const guide = {
    get step() { return currentStep(); },
    check(given: unknown) {
      const current = currentStep();
      if (!current || given !== current) throw new Refused("这一步已经变了，请刷新网页。");
      return current;
    },
    advance(current: Exclude<Step, "models">) {
      const next = steps[steps.indexOf(current) + 1];
      if (next) {
        writeFileSync(file + ".new", next, { mode: 0o600 });
        renameSync(file + ".new", file);
      } else unlinkSync(file);
      step = next;
    },
  };
  const autoSpeak = {
    read: () => settingsOf(dir).autoSpeak !== false,
    save: (value: boolean) => keep({ autoSpeak: value }),
  };
  function language(core: Core, body: Record<string, unknown>) {
    const { language, followBrowser = false } = body;
    if ((language !== "zh" && language !== "en") || typeof followBrowser !== "boolean") throw new Refused("Choose English or Chinese.");
    if (core.options.language === language && core.options.followBrowser === followBrowser) return;
    keep({ language, followBrowser });
    Object.assign(core.options, { language, followBrowser });
    core.changed();
  }
  return { keep, guide, autoSpeak, language };
}

const steps = ["models", "devices", "projects", "plugins"] as const;
export type Step = typeof steps[number];
