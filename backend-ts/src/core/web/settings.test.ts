import { expect, test } from "bun:test";
import { settingsGroups, settingsItems, settingsRoute, needsAttention } from "./settings.ts";
import type { State } from "./state.ts";

const real = { real: true, models: {}, files: {}, mcp: [] } as unknown as State;

test("网页标题只写产品名", async () => {
  expect(await Bun.file(new URL("./index.html", import.meta.url)).text()).toContain("<title>Xuanwu</title>");
});

test("设置按顺序列出可用的分类，每个分类的网址都能直接打开", () => {
  const items = settingsItems(real);
  expect(items.map(([, name]) => name)).toEqual(["模型", "插件", "设备", "语言", "授权", "记忆和习惯", "技能", "MCP", "文件", "用量", "流水"]);
  for (const [id] of items) expect(settingsRoute("settings/" + id, real)).toBe(id);
  expect(settingsRoute("settings", real)).toBe("models");
  expect(settingsRoute("settings/world", real)).toBe("models");
  for (const page of ["", "projects", "issues", "letters", "settings-other"]) expect(settingsRoute(page, real)).toBeUndefined();
});

test("试用里的模拟外面也搬进设置，没有的功能不出入口", () => {
  const trial = { real: false } as State;
  expect(settingsItems(trial).map(([, name]) => name)).toEqual(["插件", "设备", "语言", "授权", "记忆和习惯", "技能", "用量", "流水", "模拟外面"]);
  expect(settingsRoute("settings/world", trial)).toBe("world");
  expect(settingsRoute("settings/mcp", trial)).toBe("plugins");
});

test("差密钥、模型出错或备份失败时设置有点，恢复后点消失", () => {
  const service: NonNullable<State["mcp"]>[number] = { name: "资料", state: "needs_key", needs: ["TOKEN"], problem: "", about: "", how: "", tools: [] };
  const state: State = { ...real, mcp: [service] };
  expect(needsAttention(state)).toBe(true);
  state.mcp = [{ ...service, needs: [], tools: [], state: "ok" }];
  expect(needsAttention(state)).toBe(false);
  state.problem = "模型出错";
  expect(needsAttention(state)).toBe(true);
  state.problem = null;
  state.backup = { last: 1, error: "没空间了" };
  expect(needsAttention(state)).toBe(true);
  state.backup = { last: 2 };
  expect(needsAttention(state)).toBe(false);
  expect(needsAttention({ real: false } as State)).toBe(false);
});

test("设置归成六组，每个分类正好在一组里，没有能用的分类就不摆那一组", () => {
  const full = { ...real, setup: { accounts: {} } } as State;
  const groups = settingsGroups(full);
  expect(groups.map(one => one.name)).toEqual(["模型和用量", "连接", "权限", "记忆和技能", "通用", "高级"]);
  expect(groups.flatMap(one => one.items.map(([id]) => id)).sort()).toEqual(settingsItems(full).map(([id]) => id).sort());
  for (const { items } of groups) expect(items.length).toBeGreaterThan(0);
  expect(settingsGroups({ real: false } as State).flatMap(one => one.items.map(([id]) => id))).toContain("world");
});
