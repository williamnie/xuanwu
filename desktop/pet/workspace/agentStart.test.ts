import { expect, test } from "bun:test";
import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { chooseStart, directDraft, matchingTargets, startInGroup, withStartModel } from "./agentStart.ts";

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

test("点项目加号就绑定项目与电脑。别的项目草稿不能带过来，原电脑没就绪时也不挪到别处", () => {
  const group = { machineKey: "local", projectId: 2, project: "Demo" };
  const fromElsewhere = { target: "b", agent: "codex" };
  expect(startInGroup(options, group, fromElsewhere)).toEqual({ target: "a", agent: "claude", model: "sonnet" });
  const own = { target: "a", agent: "codex", model: "gpt-test" };
  expect(startInGroup(options, group, own)).toEqual(own);
  expect(startInGroup({ ...options, machines: options.machines.slice(1) }, group)).toBeUndefined();
  expect(startInGroup(options, { ...group, projectId: 999 })).toBeUndefined();
  const sameName = { machineKey: "local", project: "Demo" };
  expect(startInGroup(options, sameName)).toBeUndefined();
  expect(startInGroup(options, { ...sameName, preferred: { machine: "其他电脑", path: "/src/d" } })).toBeUndefined();
  expect(startInGroup(options, { ...sameName, preferred: { machine: "Mac", path: "/src/d" } })?.target).toBe("d");
});

test("新会话从可选模型中匹配项目默认值；已下架、目录为空时无需手填，仍可直接发送", () => {
  const change = (model: string) => ({ ...options, targets: [{ ...options.targets[0], agent: "codex", model }] });
  expect(chooseStart(change("gpt-test"), "a")?.model).toBe("gpt-test");
  expect(chooseStart(change("not-listed"), "a")).toEqual({ target: "a", agent: "codex" });
  const cold = { ...change("gpt-test"), machines: [{ key: "local", agents: [{ id: "codex" as const, models: [] }] }] };
  expect(chooseStart(cold, "a")).toEqual({ target: "a", agent: "codex" });
});

test("新建 Codex 会话沿用匹配的项目档位，换模型只保留它支持的设置", () => {
  const models = [{ id: "fast", fast: true, efforts: ["low", "high", "ultra"] }, { id: "base", fast: false, efforts: ["low"] }];
  const data: DirectOptions = {
    targets: [{ ...options.targets[0], agent: "codex", model: "fast", speed: "fast", effort: "ultra" }],
    machines: [{ key: "local", codexSettings: true, agents: [{ id: "codex", models }, { id: "claude", models: [] }] }],
  };
  const first = chooseStart(data, "a")!;
  expect(first).toEqual({ target: "a", agent: "codex", model: "fast", speed: "fast", effort: "ultra" });
  expect(withStartModel(first, "base", models)).toEqual({ target: "a", agent: "codex", model: "base" });
  const standard = { ...first, effort: "low", speed: "standard" as const };
  expect(withStartModel(standard, "base", models)).toEqual({ ...standard, model: "base" });
  expect(chooseStart(data, "a", "claude")).toEqual({ target: "a", agent: "claude" });
  const draft = directDraft(), plain = draft.request(first, "开始");
  expect(plain).toMatchObject({ speed: "fast", effort: "ultra" });
  expect(draft.request({ ...first, speed: "standard" }, "开始").requestId).not.toEqual(plain.requestId);
  data.machines[0].codexSettings = false;
  expect(startInGroup(data, undefined, first)).toEqual({ target: "a", agent: "codex", model: "fast" });
});
