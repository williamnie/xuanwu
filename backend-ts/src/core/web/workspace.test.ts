import { expect, test } from "bun:test";
import { dockMode, sheetTab, workspaceMatches } from "./workspace.ts";

test("首页、对话和单独的任务页常驻输入框，倒计时卡不会挪到首页以外的处理区", () => {
  expect(dockMode("home", "")).toBe("home");
  expect(dockMode("chat", "")).toBe("chat");
  expect(dockMode("issues", "42")).toBe("issue");
  for (const item of ["", "0", "abc", "1e3"]) expect(dockMode("issues", item)).toBe("float");
  expect(dockMode("remote", "42")).toBe("float");
  expect(dockMode("settings", "plugins")).toBe("float");
});

test("任务首选有内容的一页；跑着的先看过程，同一张任务收到新进度时保留手选页", () => {
  const content = { result: true, runs: true, history: true };
  expect(sheetTab("done", content)).toBe("result");
  expect(sheetTab("doing", content)).toBe("runs");
  expect(sheetTab("needs_user", content)).toBe("result");
  expect(sheetTab("triage", { result: false, runs: false, history: true })).toBe("body");
  expect(sheetTab("done", { ...content, result: false })).toBe("runs");
  expect(sheetTab("doing", content, "history")).toBe("history");
  expect(sheetTab("doing", content, "body")).toBe("body");
  expect(sheetTab("doing", { ...content, runs: false }, "runs")).toBe("result");
});

test("工作台搜索按编号或项目、标题筛任务，保留真实路由，隐藏项目不做快捷入口", () => {
  const issues = [{ id: 2, title: "下载修复", project: "MOVO" }, { id: 12, title: "下载回归", project: "Web" }];
  const projects = [{ id: 31, name: "MOVO", hidden: false }, { id: 32, name: "MOVO old", hidden: true }];
  const paths = (query: string) => workspaceMatches(query, issues, projects).map(one => one.path);
  expect(paths("#2")).toEqual(["issues/2"]);
  expect(paths("  movo ")).toEqual(["issues/2", "settings/projects/31"]);
  expect(paths("下载")).toEqual(["issues/2", "issues/12"]);
  expect(workspaceMatches("不在", [], [])).toEqual([]);
});
