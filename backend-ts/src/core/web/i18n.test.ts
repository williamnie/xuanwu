import { expect, test } from "bun:test";
import { join, relative, resolve } from "node:path";
import { zh, en, resolveLanguage, setLanguage, calendarDate, usd, numberText, t } from "./i18n.ts";
import { settingsItems } from "./settings.ts";
import type { State } from "./state.ts";

test("中英文词条一一对应，插入的内容也一样多", () => {
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  const slots = (text: string) => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort();
  for (const key of Object.keys(zh) as (keyof typeof zh)[]) {
    expect(en[key].trim()).toBeTruthy();
    if (key !== "chinese") expect(en[key]).not.toMatch(/\p{Script=Han}/u);
    expect(slots(en[key])).toEqual(slots(zh[key]));
  }
});

test("检查网页入口实际引用的源码，词表以外不写中文，注释不算", async () => {
  const root = import.meta.dir;
  const result = await Bun.build({ root, entrypoints: [join(root, "page.ts")], target: "browser", metafile: true });
  const dictionaries = ["zh.ts", "en.ts", "zhSettings.ts", "enSettings.ts", "zhFollowup.ts", "enFollowup.ts"];
  const files = Object.keys(result.metafile!.inputs).map(file => relative(root, resolve(file)))
    .filter(file => !file.startsWith("../") && !dictionaries.includes(file));
  expect(files).toContain("settings.ts");
  const ts = new Bun.Transpiler({ loader: "ts" });
  for (const file of [...files, "index.html", "page.css", "shell.css"]) {
    const source = await Bun.file(join(root, file)).text();
    const code = file.endsWith(".ts") ? ts.transformSync(source) : source.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code.match(/.*\p{Script=Han}.*/gu) ?? [], file).toEqual([]);
  }
});

test("跟随浏览器或手动指定，切换后菜单、日期、数字和美元马上更新，原文不动", () => {
  expect(resolveLanguage("auto", "zh-TW")).toBe("zh");
  expect(resolveLanguage("auto", "en-GB")).toBe("en");
  expect(resolveLanguage("zh", "en-US")).toBe("zh");
  expect(resolveLanguage("en", "zh-CN")).toBe("en");
  const state = { real: true } as State;
  try {
    setLanguage("en");
    expect(settingsItems(state)[0][1]).toBe("Plugins");
    expect(calendarDate("2026-01-02")).toBe("Jan 2, 2026");
    expect(numberText(12345)).toBe("12,345");
    expect(usd(1234.5)).toBe("$1,234.50");
    expect(usd(0.00001)).toBe("<$0.0001");
    expect(t("removeFile", "设置{0}$&")).toBe("Remove 设置{0}$&");
    setLanguage("zh");
    expect(settingsItems(state)[0][1]).toBe("插件");
    expect(calendarDate("2026-01-02")).toBe("2026年1月2日");
    expect(usd(1234.5)).toBe("US$1,234.50");
  } finally { setLanguage("auto"); }
});
