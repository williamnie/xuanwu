import { expect, test } from "bun:test";
import { modelOptions } from "./chatInput.ts";
import { mentionRows, shortcutAt, suggestions, type Sources } from "./chatSuggestions.ts";

const sources: Sources = {
  mentions: {
    agents: [
      { id: "codex", name: "Codex", problem: null },
      { id: "codex@linux", name: "Codex（linux）", problem: "没连着" },
    ],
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

test("@ 按 Agent 和项目分开，离线 Agent 即使搜名字也不出现", () => {
  expect(mentionRows(list("@")).rows.map((o) => o.insert)).toEqual(["@codex"]);
  expect(mentionRows(list("@"), "project").rows.map((o) => o.insert)).toEqual(["@demo"]);
  expect(list("@linux")).toEqual([]);
  expect(mentionRows(list("@co")).tab).toBe("agent");
  expect(mentionRows(list("让@样"))).toMatchObject({ tab: "project", rows: [{ insert: "@demo" }] });
});

test("没有可用 Agent 时默认展示项目，文件只在搜索时直接引用", () => {
  const mentions = { ...sources.mentions, agents: sources.mentions.agents?.slice(1) };
  const items = suggestions(shortcutAt("@", 1)!, { ...sources, mentions });
  expect(mentionRows(items).tab).toBe("project");
  expect(items).toHaveLength(1);
  expect(list("@").some((o) => o.file || o.action === "attach")).toBe(false);
  expect(mentionRows(list("@说明.md"), "project").rows[0].file?.id).toBe("a");
  expect(mentionRows(list("@说明"), "agent").rows[0].file?.id).toBe("a");
  expect(list("@文件")[0].action).toBe("attach");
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

test("/model 只列能切换的模型，同名模型按来源区分，保留完整模型 ID", () => {
  const main = { provider: "openai-codex", model: "demo/large" };
  const paid = { provider: "key:test", model: main.model };
  const models = modelOptions({
    main,
    choices: [main, paid, { provider: "openai", model: "small" }],
    keys: [{ provider: "test", name: "测试", hasKey: true, configured: true, model: main.model }],
  });
  const matches = (text: string) => suggestions(shortcutAt(text, text.length)!, { ...sources, models });
  expect(matches("/model LARGE").map((row) => row.model)).toEqual([paid]);
  expect(matches("/model 测试")[0].title).toBe("测试 · 按量付费 · demo/large");
  expect(matches("/model Codex")).toEqual([]);
});
