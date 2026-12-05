import { expect, test } from "bun:test";
import { MATTER_TOOL_NAMES } from "../matters/matterTools.ts";
import { OWNER_MATTER_TOOL_NAMES } from "../matters/ownerMatterTools.ts";
import { PI_BRAIN_READ_TOOL_NAMES, PI_BRAIN_WRITE_TOOL_NAMES, PI_SKILL_CANDIDATE_TOOL_NAMES } from "../brain/brainToolNames.ts";
import { getProject } from "../../db/repositories/projects.ts";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { conversationAuthorization } from "../../http/pi/piConversationAuthorization.ts";
import { PI_RUNNER_CHAT_ACTIONS } from "../../http/pi/piRuntime.ts";
import { managerCycleAuthorization } from "../../http/pi/piProjectControlAuthorization.ts";
import { createPiRuntimeToolKit } from "./piRuntimeTools.ts";
import { listBuiltinAssistantTools } from "./builtinToolRegistry.ts";
import { ACTION_TOOL_TYPES } from "./actionToolTypes.ts";
import { runtimeToolAuthorization } from "./runtimeToolAuthorization.ts";
import { classifyPiActionRisk } from "../actions/actionGate.ts";
import { allowedActionType } from "../actions/actionAuthorization.ts";
const openFixture = useTestDatabase();

test("direct user chat keeps its tool sets minus tools its allow-list always denies", async () => {
  const db = await openFixture(); insertProject(db, "demo");
  const project = getProject(db, "demo")!;
  const cases = [
    { label: "manual", source: "pi_tool", authorization: { mode: "manual" as const, allowedActions: ["issue.read"] } },
    { label: "attended", source: "pi_tool", authorization: { mode: "attended" as const, allowedActions: ["issue.read"] } },
    { label: "bound Runner Chat", source: "runner_chat", authorization: conversationAuthorization(false, project, PI_RUNNER_CHAT_ACTIONS) },
    { label: "unbound Runner Chat", source: "runner_chat", authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) },
    { label: "IM Runner Chat", source: "feishu_runner_chat", authorization: conversationAuthorization(false, undefined, PI_RUNNER_CHAT_ACTIONS) }
  ];
  const snapshots = [];
  for (const context of cases) for (const chatToolMode of ["full", "legacy_full"] as const) {
    const kit = createPiRuntimeToolKit(db, project, context, { promptProfile: "chat", chatToolMode });
    const search = kit.customTools.find(tool => tool.name === "capability_search")!;
    const discoverable: string[] = [];
    for (const tool of listBuiltinAssistantTools()) {
      const result = await search.execute("search", { query: tool.name }, undefined, undefined, {} as never);
      if ((result.details as { matches: { name: string }[] }).matches.some(match => match.name === tool.name)) discoverable.push(tool.name);
    }
    snapshots.push({ mode: context.label, chatToolMode, tools: kit.tools, customTools: kit.customTools.map(tool => tool.name), discoverable });
  }
  expect(snapshots).toMatchSnapshot();
});

test("manager_cycle preserves its original trusted read-only tool surface", async () => {
  const db = await openFixture(); insertProject(db, "demo"); const project = getProject(db, "demo")!;
  const kit = createPiRuntimeToolKit(db, project, { authorization: managerCycleAuthorization(project), source: "pi_manager_cycle" }, { promptProfile: "manager_cycle" });
  expect(kit.readOnlyToolNames).toMatchSnapshot();
});

test("manager tools and capability routes exclude unauthorized actions while retaining diagnose and trusted reads", async () => {
  const db = await openFixture(); insertProject(db, "demo"); const project = getProject(db, "demo")!;
  const context = { source: "pi_manager_cycle", authorization: managerCycleAuthorization(project) };
  const manager = createPiRuntimeToolKit(db, project, context, { promptProfile: "manager_cycle" });
  expect(manager.tools).toContain("issue_state_diagnose"); expect(manager.tools).not.toContain("issue_state_repair_proposal");
  expect(manager.tools).toEqual(expect.arrayContaining(["work_list", "work_read", "run_list", "run_read"]));
  // Also cover a background session using the capability-capable surface and the legacy full profile.
  const full = createPiRuntimeToolKit(db, project, context, { promptProfile: "chat", chatToolMode: "legacy_full" });
  expect(full.customTools.some(tool => tool.name === "issue_state_repair_proposal")).toBe(false);
  const search = full.customTools.find(tool => tool.name === "capability_search")!;
  const result = await search.execute("search", { query: "issue_state_repair_proposal" }, undefined, undefined, {} as never);
  expect((result.details as { matches: { name: string }[] }).matches.some(match => match.name === "issue_state_repair_proposal")).toBe(false);
  const invoke = full.customTools.find(tool => tool.name === "capability_invoke")!;
  const blocked = await invoke.execute("invoke", { tool_id: "runner-builtin:issue_state_repair_proposal", schema_hash: "0".repeat(64), arguments: {} }, undefined, undefined, {} as never);
  expect(blocked.details).toMatchObject({ status: "failed", error: "capability_not_executable" });
  expect(db.sqlite.query<{ n: number }, []>("select count(*) n from pi_actions").get()!.n).toBe(0);
});

test("all builtin action-gated tools have explicit mappings, including aliases and composite tools", () => {
  // 不经 Action Gate 的工具：notify_user（受每日上限约束）、R3 的只读全局工具、
  // R4 只出 / 改待确认卡片的工具与 ADR-XW-0101 的候选技能卡（执行要等用户在卡片上批准，批准时仍走 Action Gate）。
  // playbook_read 只返回固定的手册正文。
  // standing_instruction 只认用户这一轮的原话，自带校验（standing.test.ts）。
  // v0.4.0 主 Pi 的 Matter 工具只改玄武自己的事项状态与草稿（不代发），推送走 notify_user 同一条联系我通道。
  const exempt = new Set([...MATTER_TOOL_NAMES, ...OWNER_MATTER_TOOL_NAMES, "standing_instruction", "web_search", "playbook_read", "manual_context_intake", "notify_user", ...PI_BRAIN_READ_TOOL_NAMES, ...PI_BRAIN_WRITE_TOOL_NAMES, ...PI_SKILL_CANDIDATE_TOOL_NAMES]);
  expect(listBuiltinAssistantTools().filter(tool => !ACTION_TOOL_TYPES[tool.name] && !exempt.has(tool.name)).map(tool => tool.name)).toEqual([]);
  expect(ACTION_TOOL_TYPES.executor_issue_create_proposal).toEqual(["agent.workflow_request"]);
  expect(ACTION_TOOL_TYPES.skill_template_draft).toEqual(["skill.inspect_source"]);
});

test("background action visibility reuses the gate allowlist predicate including trusted-read and snake-case aliases", () => {
  for (const mode of ["delegated", "autonomous"] as const) for (const allowed_actions of [[], ["issue.state_diagnose"], ["issue.enqueue", "work.enqueue"]]) {
    const policy = { mode, allowed_actions };
    const surface = runtimeToolAuthorization({ source: "pi_manager_cycle", authorization: policy });
    for (const [name, types] of Object.entries(ACTION_TOOL_TYPES)) {
      const expected = types.length === 0 || types.some(action_type => {
        const risk = classifyPiActionRisk(action_type);
        return allowedActionType({ action_type, payload: {}, source: "test", risk_level: risk.riskLevel, requires_confirmation: risk.requiresConfirmation }, policy, risk.gate);
      });
      expect(surface.permits(name), `${mode}/${name}`).toBe(expected);
    }
  }
});

test("multi-action schemas and capability metadata expose only authorized operations without bypassing the execution gate", async () => {
  const db = await openFixture(); insertProject(db, "demo"); const project = getProject(db, "demo")!;
  const kit = createPiRuntimeToolKit(db, project, { source: "pi_manager_cycle", authorization: {
    mode: "delegated", allowedActions: ["work.enqueue", "run.resume", "skill.enable"], scope: { project_id: "demo" }
  } }, { promptProfile: "chat", chatToolMode: "legacy_full" });
  const operation = (name: string, key: string) => (kit.customTools.find(tool => tool.name === name)!.parameters as any).properties[key];
  expect(operation("work_control", "action")).toMatchObject({ type: "string", const: "enqueue" });
  expect(operation("run_control", "action")).toMatchObject({ type: "string", const: "resume" });
  expect(operation("skill_manage", "operation")).toMatchObject({ type: "string", const: "enable" });
  const search = kit.customTools.find(tool => tool.name === "capability_search")!;
  const searched = await search.execute("search", { query: "work_control" }, undefined, undefined, {} as never);
  const match = (searched.details as { matches: { name: string; tool_id: string; schema_hash: string; parameter_summary: { action: string } }[] }).matches.find(row => row.name === "work_control")!;
  expect(match.parameter_summary.action).not.toContain("cancel");
  const blocked = await kit.customTools.find(tool => tool.name === "capability_invoke")!.execute("invoke", {
    tool_id: match.tool_id, schema_hash: match.schema_hash,
    arguments: { action: "cancel", work_id: "xw:work:issues:1", idempotency_key: "blocked", expected_revision: 0, reason: "test" }
  }, undefined, undefined, {} as never);
  expect(blocked.details).toMatchObject({ status: "failed", error: "capability_arguments_invalid" });
  expect(db.sqlite.query<{ n: number }, []>("select count(*) n from pi_actions").get()!.n).toBe(0);
});

test("authorizedActions-only policies keep trusted reads, wildcard envelopes and approval paths", () => {
  const policy = { mode: "delegated" as const, authorizedActions: [{ action_type: "work.enqueue", project_id: "demo", payload: { work_id: "specific-target" } }] };
  const surface = runtimeToolAuthorization({ source: "pi_manager_cycle", authorization: policy });
  expect(surface.permits("work_control")).toBe(true);
  expect(surface.permits("issue_state_repair_proposal")).toBe(false);
  expect(surface.permits("issue_state_diagnose")).toBe(true);
  expect(surface.permits("run_list")).toBe(true);
  expect(runtimeToolAuthorization({ authorization: { ...policy, enforceAuthorizedReadScope: true } }).permits("run_list")).toBe(false);
  expect(runtimeToolAuthorization({ authorization: { ...policy, askOnMissingAuthorization: true } }).permits("issue_state_repair_proposal")).toBe(true);
  expect(runtimeToolAuthorization({ authorization: { ...policy, authorizedActions: [{ project_id: "demo" }] } }).permits("issue_state_repair_proposal")).toBe(true);
});
