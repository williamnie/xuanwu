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
import { timeZone } from "../followup/time.ts";
import type { StatusProfile } from "../followup/statusWatch.ts";

/** 目录下的 settings.json，随时改随时生效。 */
export interface Settings {
  language?: "en" | "zh";
  followBrowser?: boolean;
  timeZone?: string;
  statusWatch?: StatusProfile[];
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
  // 旧版本如果在这两次写入之间中断，也能从装工具接着走。
  function currentStep() {
    if (step === "models") {
      const models = settingsOf(dir).models;
      if (models?.main?.provider && models.main.model && models.helper?.provider && models.helper.model) step = "tools";
    }
    return step;
  }
  function move(to: Step | undefined): void {
    if (to) {
      writeFileSync(file + ".new", to, { mode: 0o600 });
      renameSync(file + ".new", file);
    } else if (existsSync(file)) unlinkSync(file);
    step = to;
  }
  const guide = {
    get step() { return currentStep(); },
    check(given: unknown) {
      const current = currentStep();
      if (!current || given !== current) throw new Refused("这一步已经变了，请刷新网页。");
      return current;
    },
    advance(current: Exclude<Step, "models">) { move(steps[steps.indexOf(current) + 1]); },
    /** 往回走、先用起来、以后重走一遍。模型没接上之前哪都去不了，接上了也不用回去。 */
    turn(body: { step?: unknown; back?: unknown; leave?: unknown; again?: unknown }): boolean {
      if (body.again === true) {
        if (!configurable || currentStep()) throw new Refused("引导已经开着了，请刷新网页。");
        move("tools");
        return true;
      }
      if (body.back !== true && body.leave !== true) return false;
      const current = guide.check(body.step), before = steps[steps.indexOf(current) - 1];
      if (current === "models") throw new Refused("先接上模型。");
      if (body.leave === true) move(undefined);
      else if (before === "models") throw new Refused("已经是第一步了，换模型到设置里换。");
      else move(before);
      return true;
    },
  };
  const autoSpeak = {
    read: () => settingsOf(dir).autoSpeak !== false,
    save: (value: boolean) => keep({ autoSpeak: value }),
  };
  function language(core: Core, body: Record<string, unknown>) {
    if (Object.hasOwn(body, "timeZone")) {
      if (typeof body.timeZone !== "string" || body.timeZone.length > 100) throw new Refused("请填 IANA 时区名称");
      keep({ timeZone: timeZone(body.timeZone.trim()) });
      core.changed();
      return;
    }
    const { language, followBrowser = false } = body;
    if ((language !== "zh" && language !== "en") || typeof followBrowser !== "boolean") throw new Refused("Choose English or Chinese.");
    if (core.options.language === language && core.options.followBrowser === followBrowser) return;
    keep({ language, followBrowser });
    Object.assign(core.options, { language, followBrowser });
    core.changed();
  }
  return { keep, guide, autoSpeak, language };
}

const steps = ["models", "tools", "devices", "projects", "plugins"] as const;
export type Step = typeof steps[number];
