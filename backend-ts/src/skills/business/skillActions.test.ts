import { describe, expect, test } from "bun:test";
import {
  parseCommandOutput, parseSkillActions, renderSkillCommands, renderSkillReply, shellQuote, skillActionsDigest, validateSkillParams
} from "./skillActions.ts";

export const deployActions = {
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: "有人请我上线某个服务", people: [{ source: "dingtalk", sender_key: "u-1", label: "张三" }], chats: [] },
  params: {
    service: { enum: ["order-service", "user-service"], description: "服务名" },
    env: { pattern: "^(staging|prod)$" }
  },
  commands: [{ id: "deploy", argv: ["./deploy.sh", "{service}", "--env={env}"], cwd: "~/work/ops", timeout_seconds: 600 }],
  replies: [{ id: "done", to: "requester", template: "{service} 已上线到 {env}，版本 {output.version}" }],
  limits: { on_duty_only: true, daily_cap: 5 }
};
const parse = (patch: Record<string, unknown> = {}) => parseSkillActions(JSON.stringify({ ...deployActions, ...patch }));

describe("skill actions manifest", () => {
  test("parses, renders argv with quoting and fills reply templates", () => {
    const actions = parse();
    const params = validateSkillParams(actions, { service: "order-service", env: "prod" });
    const [command] = renderSkillCommands(actions, params, "/skills/deploy");
    expect(command).toEqual({ id: "deploy", argv: ["./deploy.sh", "order-service", "--env=prod"], command: "./deploy.sh order-service --env=prod", cwd: "~/work/ops", timeout_seconds: 600 });
    const output = parseCommandOutput("building...\n{\"version\":\"1.2.3\",\"bad key\":1}");
    expect(output).toEqual({ version: "1.2.3" });
    expect(renderSkillReply(actions.replies[0]!.template, params, output)).toEqual({ text: "order-service 已上线到 prod，版本 1.2.3", missing: [] });
    expect(renderSkillReply(actions.replies[0]!.template, params, {})).toEqual({ text: "order-service 已上线到 prod，版本 ", missing: ["output.version"] });
  });

  test("digest ignores key order and whitespace but changes with meaning", () => {
    const actions = parse();
    const reordered = parseSkillActions(JSON.stringify(Object.fromEntries(Object.entries(deployActions).reverse()), null, 2));
    expect(skillActionsDigest(reordered)).toBe(skillActionsDigest(actions));
    expect(skillActionsDigest(parse({ limits: { daily_cap: 6 } }))).not.toBe(skillActionsDigest(actions));
  });

  test("rejects unsafe parameter values", () => {
    const actions = parse();
    for (const env of ["prod;rm -rf ~", "prod && reboot", "$(id)", "-rf", "../etc", "pro d", "staging\nprod", "dev"]) {
      expect(() => validateSkillParams(actions, { service: "order-service", env })).toThrow();
    }
    expect(() => validateSkillParams(actions, { service: "billing", env: "prod" })).toThrow("只能取");
    expect(() => validateSkillParams(actions, { service: "order-service" })).toThrow("缺失");
    expect(() => validateSkillParams(actions, { service: "order-service", env: "prod", extra: "x" })).toThrow("未声明");
  });

  test("rejects manifests that could run free-form code or reply to others", () => {
    const bad: Record<string, unknown>[] = [
      { commands: [{ id: "x", argv: ["bash", "-c", "deploy {service}"], cwd: "~" }] },
      { commands: [{ id: "x", argv: ["python3", "-e", "{env}"], cwd: "~" }] },
      { commands: [{ id: "x", argv: ["{service}"], cwd: "~" }] },
      { commands: [{ id: "x", argv: ["./deploy.sh", "{unknown}"], cwd: "~" }] },
      { commands: [{ id: "x", argv: ["./deploy.sh"], cwd: "relative/dir" }] },
      { commands: [{ id: "x", argv: ["./deploy.sh"], cwd: "~/{env}" }] },
      { replies: [{ id: "r", to: "someone-else", template: "hi" }] },
      { replies: [{ id: "r", to: "requester", template: "{secret}" }] },
      { trigger: { summary: "任何人", people: [], chats: [] } },
      { params: { env: { description: "无约束" } } },
      { params: { env: { pattern: "prod" } } },
      { params: { env: { enum: ["prod; reboot"] } } },
      { schema_version: "v0" },
      { commands: [], replies: [] }
    ];
    for (const patch of bad) expect(() => parse(patch)).toThrow("actions.json");
  });

  test("matches and auto_when come together, and manifests without them keep their digest", () => {
    const trigger = deployActions.trigger;
    const plain = parse();
    expect(plain.trigger).not.toHaveProperty("matches");
    expect(() => parse({ trigger: { ...trigger, matches: "发来分支" } })).toThrow("auto_when");
    const split = parse({ trigger: { ...trigger, matches: "发来分支", auto_when: "参数齐全" } });
    expect(split.trigger).toMatchObject({ matches: "发来分支", auto_when: "参数齐全" });
    expect(skillActionsDigest(split)).not.toBe(skillActionsDigest(plain));
  });

  test("allows fixed interpreter scripts and skill_dir paths", () => {
    const actions = parse({ commands: [{ id: "run", argv: ["bash", "{skill_dir}/scripts/deploy.sh", "{service}"], cwd: "{skill_dir}" }] });
    const [command] = renderSkillCommands(actions, { service: "user-service", env: "prod" }, "/opt/skill dir");
    expect(command!.command).toBe("bash '/opt/skill dir/scripts/deploy.sh' user-service");
    expect(command!.cwd).toBe("/opt/skill dir");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });
});
