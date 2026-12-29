import { expect, test } from "bun:test";
import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { chooseStart, directDraft, matchingTargets } from "./agentStart.ts";

const options: DirectOptions = {
  targets: [
    { id: "a", machineKey: "local", machine: "Mac", projectId: 2, project: "Demo", path: "/src/a", agent: "claude", model: "sonnet" },
    { id: "b", machineKey: "other", machine: "Mac", projectId: 2, project: "Demo", path: "/src/a", agent: "claude", model: "sonnet" },
    { id: "c", machineKey: "local", machine: "Mac", project: "Demo", path: "/src/c" },
    { id: "d", machineKey: "local", machine: "Mac", project: "Demo", path: "/src/d" },
  ],
  machines: [
    { key: "local", agents: [{ id: "codex", models: [{ id: "gpt-test" }] }, { id: "claude", models: [{ id: "sonnet" }] }] },
    { key: "other", agents: [{ id: "codex", models: [] }] },
  ],
};

test("项目加号按电脑标识和项目编号预选，不拿同名电脑、同名目录或旧项目顶替", () => {
  const seed = { machineKey: "other", projectId: 2, project: "old-name" };
  expect(matchingTargets(options, seed).map(row => row.id)).toEqual(["b"]);
  expect(matchingTargets(options, { ...seed, machineKey: "unknown" })).toEqual([]);
  expect(matchingTargets(options, { ...seed, projectId: 3 })).toEqual([]);
  expect(matchingTargets(options, { machineKey: "local", project: "Demo" }).map(row => row.id)).toEqual(["c", "d"]);
});

test("没有历史会话也能新建。换电脑或 Agent 只选该电脑可用的模型，不继承另一位的默认模型", () => {
  expect(chooseStart(options, "a")).toEqual({ target: "a", agent: "claude", model: "sonnet" });
  expect(chooseStart(options, "a", "codex")).toEqual({ target: "a", agent: "codex" });
  expect(chooseStart(options, "b")).toEqual({ target: "b", agent: "codex" });
  expect(chooseStart(options, "d")).toEqual({ target: "d", agent: "codex" });
  expect(chooseStart(options, "gone")).toBeUndefined();
  expect(chooseStart(options, "b", "claude")).toBeUndefined();
  expect(chooseStart({ ...options, machines: [] }, "a")).toBeUndefined();
});

test("第一句直接建会话，保留原文。重试沿用编号，改目标、模型或成功后再开都另起编号", () => {
  const draft = directDraft(), selected = { target: "a", agent: "codex" }, text = "  只读核对\n别提交  ";
  const first = draft.request(selected, text);
  expect(first).toEqual({ op: "createSession", ...selected, text, requestId: expect.any(String) });
  expect(draft.request(selected, text)).toEqual(first);
  const changed = draft.request({ ...selected, model: "gpt-test" }, text);
  expect(changed.requestId).not.toBe(first.requestId);
  const switched = draft.request({ ...selected, target: "b", model: "gpt-test" }, text);
  expect(switched.requestId).not.toBe(changed.requestId);
  draft.sent();
  expect(draft.request({ ...selected, target: "b", model: "gpt-test" }, text).requestId).not.toBe(switched.requestId);
});
