import { expect, test } from "bun:test";
import type { BoardIssue } from "../../../backend-ts/src/core/packages/issues/issues.ts";
import { relatedTasks } from "./relatedTasks.ts";

const job = { ref: "J87", kind: "code", task: "发布示例站", progress: "", startedAt: 1 };
const issue: BoardIssue = {
  id: 43, ref: "Issue #43", job: job.ref, title: "更新首页", status: "doing",
  project: "示例站", machine: "本机", by: "玄武", agent: "codex", speed: null, then: "deploy",
  running: true, after: [], note: "", at: 1,
};

test("正在运行时先有任务号，收到看板快照后换成唯一的 Issue 入口", () => {
  expect(relatedTasks([job], [])).toMatchObject([{ path: "focus/J87", title: "发布示例站" }]);
  const rows = relatedTasks([job], [issue]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ path: "issues/43", title: "更新首页" });
  expect(rows[0].label).toContain("Issue #43");
  expect(rows[0].label).toContain("codex");
});

test("代码助手退出后保留核实中的卡，等你处理时打开同一张，完成或取消才收起", () => {
  const verifying = { ...issue, running: false, note: "做完了，等着验收" };
  expect(relatedTasks([], [verifying])).toMatchObject([{ path: "issues/43", label: "Issue #43 · 验收中" }]);
  expect(relatedTasks([], [{ ...verifying, status: "needs_user" }])).toMatchObject([{ path: "issues/43", label: "Issue #43 · 等你处理" }]);
  for (const status of ["done", "cancelled", "triage", "queued"] as const) {
    expect(relatedTasks([], [{ ...verifying, status }])).toHaveLength(0);
  }
});

test("同名任务按编号打开，辅助查询标明用途，不会冒充另一个发布任务", () => {
  const rows = relatedTasks([job, { ...job, kind: "code_look", ref: "J88" }, { ...job, kind: "agent", ref: "J89" }],
    [issue, { ...issue, id: 44, ref: "Issue #44", job: "J90", running: false }]);
  expect(rows.map(one => one.path).sort()).toEqual(["focus/J88", "focus/J89", "issues/43", "issues/44"]);
  expect(rows.find(one => one.path === "focus/J88")?.label).toBe("只读调查");
  expect(rows.find(one => one.path === "focus/J89")?.label).toBe("辅助任务");
});

test("已关闭或稍后的待处理任务不再绕过忽略记录回到列表", () => {
  const waitingA = { ...issue, id: 45, ref: "Issue #45", job: null, status: "needs_user" as const, running: false };
  const waitingB = { ...issue, id: 46, ref: "Issue #46", job: null, status: "needs_user" as const, running: false };
  const rows = (relatedTasks as (jobs: typeof job[], issues: BoardIssue[], dismissible?: Record<string, string>) => ReturnType<typeof relatedTasks>)(
    [],
    [waitingA, waitingB],
    { "issue:46:question": "v46" },
  );
  expect(rows.map(one => one.path)).toEqual(["issues/46"]);
});
