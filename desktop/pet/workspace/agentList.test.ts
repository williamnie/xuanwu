import { expect, test } from "bun:test";
import type { AppAgentSessionSummary } from "../../../backend-ts/src/app/appSessionContract.ts";
import { groupsFor, machineOptions, shortAge } from "./agentList.ts";

const row = (id: string, extra: Partial<AppAgentSessionSummary> = {}): AppAgentSessionSummary => ({
  id,
  project: "demo",
  project_id: 1,
  agent: "codex",
  title: "修复对话",
  branch: "main",
  machine: "Mac",
  machine_key: "local-1",
  open: true,
  asking: false,
  last_active_at: "2026-12-28T08:00:00Z",
  ...extra,
});
const rows = [
  row("a"),
  row("b", { project_id: 2, machine_key: "remote-2" }),
  row("c", { agent: "claude" }),
  row("d", { project_id: undefined }),
];

test("按项目归组保留最近顺序，同名的项目和未关联的目录分开", () => {
  const grouped = groupsFor(rows, "", "", "");
  expect(grouped.map((g) => g.rows.map((s) => s.id))).toEqual([["a", "c"], ["b"], ["d"]]);
  expect(groupsFor(rows, "other", "", "")[0].rows.map((s) => s.id)).toEqual(["d"]);
});
test("同名来源电脑可以区分，支持叠加项目、电脑和关键词筛选", () => {
  const choices = machineOptions(rows);
  expect(choices.size).toBe(2);
  expect(choices.get("local-1")).not.toBe(choices.get("remote-2"));
  expect(groupsFor(rows, "1", "local-1", " CLAUDE ")[0].rows.map((s) => s.id)).toEqual(["c"]);
  expect(groupsFor(rows, "1", "remote-2", "")).toEqual([]);
});
test("紧凑时间不出现负值，分钟、小时、天、周切换", () => {
  const now = Date.now();
  expect([-1, 1, 60, 1440, 10080].map((n) => shortAge(new Date(now - n * 60000).toISOString(), now))).toEqual([
    "刚刚",
    "1m",
    "1h",
    "1d",
    "1w",
  ]);
});

test("同一项目按来源分开，电脑名不能代替本机标识，旧会话不猜来源", () => {
  const mixed = [
    row("a", { machine_key: "local", machine: "Mac" }),
    row("b", { machine_key: "node-a", machine: "Mac" }),
    row("c", { machine_key: "node-b", machine: "本机" }),
    row("d", { machine_key: undefined, machine: "Mac" }),
    row("e", { machine_key: "local" }),
  ];
  const groups = groupsFor(mixed, "1", "", "");
  expect(groups.map((g) => [g.source, g.rows.map((s) => s.id)])).toEqual([
    ["local", ["a", "e"]],
    ["remote", ["b"]],
    ["remote", ["c"]],
    ["unknown", ["d"]],
  ]);
  expect(groupsFor(mixed, "1", "node-b", "")[0].rows.map((s) => s.id)).toEqual(["c"]);
});
