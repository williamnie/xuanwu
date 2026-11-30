import { expect, test } from "bun:test";
import { mergeToolActivity, toolActivityLabel } from "./toolActivity.ts";

test("tool label prefers the argument that says what is being done, on one short line", () => {
  expect(toolActivityLabel({ limit: 5, query: "  部署\n玄武  " })).toBe("部署 玄武");
  expect(toolActivityLabel({ issue_id: 1179 })).toBe("issue_id 1179");
  expect(toolActivityLabel({ other: "x".repeat(200) })).toHaveLength(80);
  expect(toolActivityLabel({})).toBe("");
  expect(toolActivityLabel(undefined)).toBe("");
});

test("merge appends on start and only updates state on end", () => {
  const started = mergeToolActivity([], { id: "a", name: "issue_query", label: "1179", state: "running" });
  expect(mergeToolActivity(started, { id: "a", name: "issue_query", label: "", state: "error" }))
    .toEqual([{ id: "a", name: "issue_query", label: "1179", state: "error" }]);
});
