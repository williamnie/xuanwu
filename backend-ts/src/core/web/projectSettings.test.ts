import { test, expect } from "bun:test";
import { projectLinks, oldProjectRoute } from "./projectScope.ts";
import { dockMode } from "./workspace.ts";
import { settingsGroups, settingsItems, settingsRoute } from "./settings.ts";
import type { State } from "./state.ts";

test("项目只有一个设置入口，关闭插件后不保留失效菜单", () => {
  const s = { real: true, pages: [{ id: "projects", view: { projects: [] } }] } as unknown as State;
  expect(settingsGroups(s).filter(group => group.items.some(([id]) => id === "projects")).map(group => group.name)).toEqual(["项目"]);
  expect(settingsRoute("settings/projects/7", s)).toBe("projects");
  s.pages = [];
  expect(settingsItems(s).some(([id]) => id === "projects")).toBe(false);
  expect(settingsRoute("settings/projects/7", s)).not.toBe("projects");
});

test("旧工作空间链接转到全局筛选或项目设置，不再有项目输入框", () => {
  expect(oldProjectRoute("projects")).toEqual({ path: "settings/projects" });
  for (const tab of ["", "/overview", "/settings", "/profile"]) {
    expect(oldProjectRoute("projects/7" + tab)).toEqual({ path: "settings/projects/7" });
  }
  expect(oldProjectRoute("projects/7/board")).toEqual({ path: "issues", filter: 7 });
  expect(oldProjectRoute("projects/7/sessions")).toEqual({ path: "remote", filter: 7 });
  for (const where of ["settings/projects/7", "projects/0", "projects/1e3", "projects/7/unknown", "projects/7/board/other", "projects/9007199254740992"]) expect(oldProjectRoute(where)).toBeUndefined();
  expect(dockMode("projects", "7")).toBe("float");
});

test("常用链接只认可访问的网页地址，保留路径并排除带凭据、脚本和重复地址", () => {
  const links = projectLinks("git.example.org/team/demo", "测试 https://dev.example.org/app\nhttps://dev.example.org/app\nhttps://user:pass@example.org\njavascript:alert(1)");
  expect(links.map(link => link.href)).toEqual(["https://git.example.org/team/demo", "https://dev.example.org/app"]);
});

test("项目编辑器不再打包发布表单，保留默认执行配置", async () => {
  const result = await Bun.build({ entrypoints: [import.meta.dir + "/projectSettings.ts"], target: "browser" });
  const script = await result.outputs[0].text();
  expect(script).toContain("保存配置");
  expect(script.match(/release_target|release_profile|设置推送和上线|Save deployment settings/g)).toBeNull();
});
