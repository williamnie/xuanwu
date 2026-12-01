import { describe, expect, test } from "bun:test";
import { bt, textKeys, translateText, withSystemLanguage } from "./text.ts";

describe("backend i18n catalogs", () => {
  test("Chinese and English catalogs have the same keys", () => {
    expect(textKeys("en-US")).toEqual(textKeys("zh-CN"));
  });

  test("placeholders match across languages", () => {
    const names = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join();
    const mismatched = textKeys("zh-CN").filter((key) => names(translateText("zh-CN", key)) !== names(translateText("en-US", key)));
    expect(mismatched).toEqual([]);
  });

  test("English copy contains no Chinese", () => {
    const untranslated = textKeys("en-US").filter((key) => /[　-〿一-鿿＀-￯]/.test(translateText("en-US", key)));
    expect(untranslated).toEqual([]);
  });

  test("bt follows the system language", () => {
    expect(bt("b.app.fcm.3")).toBe("你的简报已准备好");
    expect(withSystemLanguage("en-US", () => bt("b.app.fcm.3"))).toBe("Your brief is ready");
    expect(withSystemLanguage("en-US", () => bt("b.app.fcm.5", { count: 2 }))).toBe("2 items waiting for you");
  });
});
