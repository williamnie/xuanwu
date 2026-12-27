import { expect, test } from "bun:test";
import { setLanguage } from "./i18n.ts";
import { stepWords } from "./steps.ts";

test("正在做的一步说大白话，不认识的工具也有话说，不把工具名甩给主人", () => {
  try {
    setLanguage("zh");
    expect(stepWords("web_search")).toBe("正在上网查");
    expect(stepWords("run_command")).toBe("正在跑命令");
    for (const name of ["mcp_abc_xyz", "没见过的", "constructor", ""]) expect(stepWords(name)).toBe("正在做事");
    setLanguage("en");
    expect(stepWords("web_search")).toBe("Searching the web");
  } finally { setLanguage("zh"); }
});
