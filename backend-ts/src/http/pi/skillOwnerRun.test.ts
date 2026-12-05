// v0.4.0 M2.5：主人一句话直接跑已采纳的技能。构造数据；命令只用 echo。
import { describe, expect, test } from "bun:test";
import { listPiActions } from "../../db/repositories/pi/actions.ts";
import { createSkillCandidate, getSkillCandidate } from "../../skills/business/skillCandidates.ts";
import { createSkillOwnerRunTools } from "../../skills/business/skillOwnerRun.ts";
import { autonomyFixture, type AutonomyFixture } from "./piInboxAutonomy.testFixture.ts";
import { readUserTimeZone } from "../../pi/contact/userSchedule.ts";
import { localNow, runDueSkillSchedules } from "../../skills/business/skillSchedule.ts";
import { parseSkillActions } from "../../skills/business/skillActions.ts";
import { installRemoteSkillCommandRunner } from "../../nodes/nodeSkillCommand.ts";

const setup = autonomyFixture("xuanwu-skill-owner-run-");
const SKILL_MD = "---\nname: tank-light\ndescription: 开关鱼缸灯\n---\n按主人说的开或关鱼缸灯。\n";
const actionsJson = (schedule: unknown[] = [], extra: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: "xw.skill-actions.v1", ...extra,
  trigger: { summary: "开关鱼缸灯", people: [], chats: [], owner: true, ...(schedule.length ? { schedule } : {}) },
  params: { state: { description: "on 或 off", enum: ["on", "off"] } },
  commands: [{ id: "switch", argv: ["echo", "{\"light\":\"{state}\"}"], cwd: "~" }],
  replies: [],
  limits: { on_duty_only: true }
});

async function adopt(f: AutonomyFixture, actions = actionsJson()) {
  const { candidate, proposal } = createSkillCandidate(f.db, { skill_id: "tank-light", skill_md: SKILL_MD, actions_json: actions, origin: "user", kind: "new" });
  expect((await f.call(`/api/pi/action-proposals/${proposal.id}/approve`, { method: "POST", json: {} })).status).toBe(200);
  expect(getSkillCandidate(f.db, candidate.id)?.status).toBe("kept");
}

const ownerTurn = (prompt: string, id = "turn-1") => ({ source: "runner_chat", sourceTurn: { id, userPrompt: prompt } });
async function call(f: AutonomyFixture, context: Record<string, unknown>, input: unknown) {
  const [tool] = createSkillOwnerRunTools(f.db, context as never);
  return (await tool!.execute("t", input as never, undefined, undefined, undefined as never)).details as Record<string, any>;
}

describe("owner runs an adopted skill with one sentence", () => {
  test("lists adopted skills, runs one directly without a card, and rejects params outside the declaration", async () => {
    const f = await setup();
    await adopt(f);
    expect((await call(f, ownerTurn("有哪些技能"), {})).skills).toEqual([{ skill_id: "tank-light", summary: "开关鱼缸灯", params: { state: "on 或 off" } }]);

    const ran = await call(f, ownerTurn("把鱼缸灯打开"), { skill_id: "tank-light", params: { state: "on" } });
    expect(ran.status).toBe("completed");
    const action = listPiActions(f.db, {}).find((item) => item.action_type === "skill.run")!;
    expect(action.status).toBe("completed");
    expect(JSON.parse(action.result_json)).toMatchObject({ status: "succeeded", commands: [{ id: "switch", exit_code: 0, output_tail: "{\"light\":\"on\"}" }] });

    expect((await call(f, ownerTurn("把鱼缸灯调成紫色", "turn-2"), { skill_id: "tank-light", params: { state: "purple" } })).ok).toBe(false);
    expect((await call(f, ownerTurn("开灯", "turn-3"), { skill_id: "not-adopted", params: {} })).message).toContain("not adopted");
  });

  test("only the owner's own chat turn can run a skill", async () => {
    const f = await setup();
    await adopt(f);
    expect(createSkillOwnerRunTools(f.db, { source: "inbox_triage" } as never)).toEqual([]);
    expect((await call(f, { source: "runner_chat" }, { skill_id: "tank-light", params: { state: "on" } })).ok).toBe(false);
  });

  test("a declared schedule runs once per slot with its fixed params, and a declaration without any trigger or with bad params is rejected", async () => {
    const f = await setup();
    const now = new Date();
    const local = localNow(new Date(now.getTime() - 10 * 60_000), readUserTimeZone(f.db).time_zone);
    const at = `${String(Math.floor(local.minutes / 60)).padStart(2, "0")}:${String(local.minutes % 60).padStart(2, "0")}`;
    await adopt(f, actionsJson([{ at, params: { state: "off" } }]));
    // 跨午夜时「10 分钟前」落在昨天，本地分钟数会比现在大：这种时刻不验证，避免测试随时间抖动。
    if (localNow(now, readUserTimeZone(f.db).time_zone).minutes < local.minutes) return;
    expect(await runDueSkillSchedules(f.db, now)).toEqual([{ skill_id: "tank-light", at, status: "completed" }]);
    await runDueSkillSchedules(f.db, now);
    const runs = listPiActions(f.db, {}).filter((item) => item.action_type === "skill.run");
    expect(runs).toHaveLength(1);
    expect(JSON.parse(runs[0]!.payload_json)).toMatchObject({ params: { state: "off" }, trigger: "schedule" });

    const bare = JSON.parse(actionsJson());
    bare.trigger.owner = false;
    expect(() => parseSkillActions(JSON.stringify(bare))).toThrow("trigger");
    expect(() => parseSkillActions(actionsJson([{ at: "25:00" }]))).toThrow("HH:MM");
    expect(() => parseSkillActions(actionsJson([{ at: "08:00", params: { state: "purple" } }]))).toThrow("schedule[0].params");
  });

  test("a skill declared to run on a node sends its commands to that node with the raw cwd", async () => {
    const f = await setup();
    await adopt(f, actionsJson([], { runs_on: "node_home1" }));
    const sent: unknown[] = [];
    const uninstall = installRemoteSkillCommandRunner(async (nodeId, request) => {
      sent.push({ nodeId, ...request });
      return { command: request.command, cwd: "/home/n", exit_code: 0, timed_out: false, duration_ms: 1, stdout: "{\"light\":\"on\"}", stderr: "", stdout_truncated: false, stderr_truncated: false };
    });
    try {
      expect((await call(f, ownerTurn("开鱼缸灯"), { skill_id: "tank-light", params: { state: "on" } })).status).toBe("completed");
    } finally { uninstall(); }
    expect(sent).toEqual([{ nodeId: "node_home1", command: "echo '{\"light\":\"on\"}'", cwd: "~", timeout_seconds: expect.any(Number) }]);
    expect(() => parseSkillActions(actionsJson([], { runs_on: "laptop" }))).toThrow("runs_on");
    const withSkillDir = JSON.parse(actionsJson([], { runs_on: "node_home1" }));
    withSkillDir.commands[0].cwd = "{skill_dir}";
    expect(() => parseSkillActions(JSON.stringify(withSkillDir))).toThrow("{skill_dir}");
  });
});
