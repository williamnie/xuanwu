import { expect, test } from "bun:test";
import { shortcutAt, suggestions, type Sources } from "./chatSuggestions.ts";

const sources: Sources = {
  mentions: {
    agents: [{ id: "codex", name: "Codex", problem: null }],
    projects: [{ id: "demo", aliases: ["样例"], note: "本机" }],
  },
  skills: [
    { name: "周报", when: "整理进度", off: false },
    { name: "隐藏", when: "停用", off: true },
  ],
  files: [{ id: "a", name: "说明.md", kind: "file" }],
  mcp: false,
};
const list = (text: string) => suggestions(shortcutAt(text, text.length)!, sources);

test("在光标处识别三种入口，不接管邮箱、金额、网址和路径", () => {
  for (const text of ["发给 a@b", "支付 $25", "https://demo", "src/tools", "/usr/bin", "a/b", "普通文字"]) {
    expect(shortcutAt(text, text.length)).toBeUndefined();
  }
  expect(shortcutAt("请让@co 看看", 5)).toEqual({ from: 2, symbol: "@", word: "co" });
  expect(shortcutAt("请用$周", 4)?.symbol).toBe("$");
  expect(shortcutAt("草稿\n/usage", 9)?.word).toBe("usage");
});

test("@ 可以点名 Agent、项目别名，引用附件或打开本机文件选择器", () => {
  expect(list("@co")[0].insert).toBe("@codex");
  expect(list("让@样")[0].insert).toBe("@demo");
  expect(list("@说明.md")[0].file?.id).toBe("a");
  expect(list("@").some((o) => o.action === "attach")).toBe(true);
  expect(suggestions(shortcutAt("@", 1)!, { ...sources, mentions: {}, files: [] })[0].action).toBe("attach");
});

test("$ 和 / 都能按技能名称和说明过滤，不提供停用技能", () => {
  expect(list("$进度").map((o) => o.insert)).toEqual(["$周报"]);
  expect(list("/周")[0].insert).toBe("$周报");
  expect(list("$隐藏")).toEqual([]);
  expect(list("$").map((o) => o.insert)).toEqual(["$周报"]);
});

test("斜杠命令只提供可用操作，计划和审查留在草稿", () => {
  expect(list("/usage")[0].route).toBe("settings/usage");
  expect(list("/model")[0].action).toBe("model");
  expect(list("/plan")[0].insert).toContain("计划");
  expect(list("/review")[0].insert).toContain("审查");
  expect(list("/mcp")).toEqual([]);
  expect(list("/没有这个命令")).toEqual([]);
});
