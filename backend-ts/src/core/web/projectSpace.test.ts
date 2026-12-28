import { test, expect } from "bun:test";
import { projectRoute, projectGroups, projectMessage, projectLinks, projectSessions } from "./projectScope.ts";
import { dockMode } from "./workspace.ts";

test("工作空间可直达、刷新和返回，错地址不会指向别的项目", () => {
  expect(projectRoute("7")).toEqual({ id: 7, tab: "overview" });
  for (const tab of ["board", "sessions", "profile", "settings"] as const) {
    expect(projectRoute("7/" + tab)).toEqual({ id: 7, tab });
  }
  for (const bad of ["", "0", "1e3", "9/unknown", "7/board/another", "9007199254740992"]) expect(projectRoute(bad)).toBeUndefined();
  expect(dockMode("projects", "7")).toBe("project");
  expect(dockMode("projects", "7/board")).toBe("project");
  expect(dockMode("projects", "")).toBe("float");
});

test("项目概览和会话只认编号，不猜同名项目，已取消不算交付", () => {
  const issues = (["needs_user", "queued", "doing", "triage", "done", "cancelled", "done"] as const)
    .map((status, id) => ({ status, id, projectId: 7, at: id, project: "同名" }));
  const groups = projectGroups(7, [...issues, { ...issues[0], projectId: 8 }, { ...issues[0], projectId: undefined }]);
  expect(groups.waiting).toEqual([issues[0]]);
  expect(groups.running).toEqual([issues[2], issues[1]]);
  expect(groups.planned).toEqual([issues[3]]);
  expect(groups.delivered).toEqual([issues[6], issues[4]]);
  const list = [{ project_id: 8 }, { project_id: 7 }, { project_id: undefined }];
  expect(projectSessions(7, list)).toEqual([list[1]]);
});

test("交代带上当前项目，已点名不重复，保留点名的 AI 和附件消息", () => {
  expect(projectMessage("MOVO-Web", "看看下载")).toBe("@MOVO-Web 看看下载");
  expect(projectMessage("MOVO-Web", "@codex 看看下载")).toContain("@codex");
  expect(projectMessage("MOVO-Web", "@MOVO-Web 看看下载")).toBe("@MOVO-Web 看看下载");
  expect(projectMessage("MOVO", "@MOVO-Web")).toBe("@MOVO @MOVO-Web");
  expect(projectMessage("玄武", "")).toBe("@玄武");
});

test("常用链接只认可访问的网页地址，保留路径并排除带凭据、脚本和重复地址", () => {
  const links = projectLinks("git.example.org/team/demo", "测试 https://dev.example.org/app\nhttps://dev.example.org/app\nhttps://user:pass@example.org\njavascript:alert(1)");
  expect(links.map(link => link.href)).toEqual(["https://git.example.org/team/demo", "https://dev.example.org/app"]);
});
