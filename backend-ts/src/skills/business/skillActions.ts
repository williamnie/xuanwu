/**
 * ADR-XW-0101 第 4 节：业务技能的行动清单 `actions.json`（`xw.skill-actions.v1`）。
 *
 * 只做确定性的校验与展开，不执行任何东西：
 * - 命令是 argv 模板，参数只能来自 `params`，取值必须命中 enum 或锚定正则，且只含安全字符、不以 `-` 开头；
 * - 解释器（sh、python 等）带 -c / -e 时 argv 不许出现参数占位符；
 * - 回复只能发给请求人，模板变量只能取参数和命令输出（旧技能里的 {issue.<id>} 仍能通过校验，但派了任务的技能派活时不起草回复，见 skillRun.ts）；
 * - 派活（issues）只能派到写死的已登记项目，标题 / 正文 / 验收是模板，只能取参数和命令输出，别人消息原文不进任务；
 * - 触发范围必须写明人或会话（第 8 节第 1 条）。
 */
import { createHash } from "node:crypto";
import { SkillLibraryError } from "../managedTypes.ts";

export const SKILL_ACTIONS_SCHEMA = "xw.skill-actions.v1";
export const SKILL_ACTIONS_FILE = "actions.json";

export type SkillTriggerPerson = { source: string; sender_key: string; label: string };
export type SkillTriggerChat = { id: number; label: string };
export type SkillParam = { description: string; enum?: string[]; pattern?: string };
export type SkillCommand = { id: string; argv: string[]; cwd: string; timeout_seconds: number };
export type SkillReply = { id: string; to: "requester"; template: string };
/** 派给 coding agent 的任务。是否真的开工由执行方式决定：用户点了执行卡才开工，放权自动时只出计划卡。 */
export type SkillIssue = { id: string; project: string; provider: "codex" | "claude" | ""; title: string; body: string; acceptance: string; start: boolean };
export type SkillActions = {
  schema_version: typeof SKILL_ACTIONS_SCHEMA;
  trigger: { summary: string; people: SkillTriggerPerson[]; chats: SkillTriggerChat[] };
  params: Record<string, SkillParam>;
  commands: SkillCommand[];
  issues: SkillIssue[];
  replies: SkillReply[];
  limits: { on_duty_only: boolean; daily_cap: number | null };
};
export type RenderedCommand = { id: string; argv: string[]; command: string; cwd: string; timeout_seconds: number };

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
/** 参数值：字母（含中文）、数字和少量符号；没有空白、引号、Shell 元字符。进命令的参数用这个。 */
const SAFE_VALUE = /^[\p{L}\p{N}._:@/+=,%-]{1,128}$/u;
/**
 * 只进任务 / 回复文字、不进命令的参数：另外允许空格和括号（真实页面名多带空格，如 "TikTok to GIF"）。
 * 仍不许换行、引号、反引号和 $ ; | & < > 等 Shell 元字符。
 */
const SAFE_TEXT_VALUE = /^[\p{L}\p{N}._:@/+=,%() （）-]{1,128}$/u;
const PLACEHOLDER = /\{([a-z][a-z0-9_.]{0,63})\}/g;
const INTERPRETERS = new Set(["sh", "bash", "zsh", "fish", "dash", "python", "python3", "node", "bun", "deno", "perl", "ruby", "php", "osascript", "eval", "env", "xargs", "sudo"]);
const INLINE_CODE_FLAGS = new Set(["-c", "-e", "--eval", "-command", "--command", "-p", "--print"]);
const MAX_TIMEOUT = 1800;

const fail = (message: string): never => { throw new SkillLibraryError(400, `actions.json：${message}`); };

export function parseSkillActions(text: string): SkillActions {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return fail("不是合法的 JSON"); }
  const input = object(raw, "顶层");
  if (input.schema_version !== SKILL_ACTIONS_SCHEMA) fail(`schema_version 必须是 ${SKILL_ACTIONS_SCHEMA}`);
  // 不认识的字段直接拒：线上 2026-11-19 玄武写成 dispatches / project_id，旧解析器静默忽略，卡片看着合规、留下后派活却没了。
  onlyKeys(input, "顶层", ["schema_version", "trigger", "params", "commands", "issues", "replies", "limits"], { dispatches: "issues" });
  const params = parseParams(input.params);
  const actions: SkillActions = {
    schema_version: SKILL_ACTIONS_SCHEMA,
    trigger: parseTrigger(input.trigger),
    params,
    commands: list(input.commands ?? [], "commands", 0, 5).map((item, index) => parseCommand(item, index, params)),
    issues: [],
    replies: [],
    limits: parseLimits(input.limits)
  };
  for (const name of commandParams(actions)) {
    if (params[name]?.enum?.some((value) => !safeValue(value))) fail(`params.${name} 用在命令里，enum 的取值不能有空格或括号`);
  }
  actions.issues = list(input.issues ?? [], "issues", 0, 3).map((item, index) => parseIssue(item, index, params));
  const issueIds = new Set(actions.issues.map((issue) => issue.id));
  if (issueIds.size !== actions.issues.length) fail("issues 的 id 不能重复");
  actions.replies = list(input.replies ?? [], "replies", 0, 3).map((item, index) => parseReply(item, index, params, issueIds));
  if (actions.commands.length === 0 && actions.replies.length === 0 && actions.issues.length === 0) fail("commands、issues、replies 不能都为空");
  return actions;
}

/** 摘要按规范化后的内容计算：只改空白或字段顺序不会让授权失效，改了任何语义都会。 */
export function skillActionsDigest(actions: SkillActions): string {
  // 没有派活的清单按加 issues 之前的形状算摘要，已有授权不因这次升级失效。
  const { issues, ...rest } = actions;
  return createHash("sha256").update(canonical(issues.length ? actions : rest)).digest("hex");
}

/** 校验模型给出的参数：多给、少给、取值不合规都拒绝。返回只含声明过的参数。 */
export function validateSkillParams(actions: SkillActions, input: unknown): Record<string, string> {
  const values = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const extra = Object.keys(values).filter((key) => !(key in actions.params));
  if (extra.length) fail(`未声明的参数 ${extra.join(", ")}`);
  const inCommands = commandParams(actions);
  const result: Record<string, string> = {};
  for (const [name, param] of Object.entries(actions.params)) {
    const value = values[name];
    const safe = inCommands.has(name) ? safeValue : safeTextValue;
    if (typeof value !== "string" || !safe(value)) fail(`参数 ${name} 缺失或含不允许的字符`);
    const text = value as string;
    if (param.enum && !param.enum.includes(text)) fail(`参数 ${name} 只能取 ${param.enum.join(" / ")}`);
    if (param.pattern && !new RegExp(param.pattern, "u").test(text)) fail(`参数 ${name} 不符合 ${param.pattern}`);
    result[name] = text;
  }
  return result;
}

export function renderSkillCommands(actions: SkillActions, params: Record<string, string>, skillDir: string): RenderedCommand[] {
  return actions.commands.map((command) => {
    const argv = command.argv.map((arg) => arg.replace(PLACEHOLDER, (_, name: string) => name === "skill_dir" ? skillDir : params[name] ?? fail(`参数 ${name} 缺失`)));
    const cwd = command.cwd === "{skill_dir}" ? skillDir : command.cwd;
    return { id: command.id, argv, command: argv.map(shellQuote).join(" "), cwd, timeout_seconds: command.timeout_seconds };
  });
}

/** 命令输出的最后一行若是 JSON 对象，作为 `output.<key>` 供回复模板使用。 */
export function parseCommandOutput(stdout: string): Record<string, string> {
  const line = stdout.trim().split("\n").at(-1)?.trim() ?? "";
  if (!line.startsWith("{")) return {};
  try {
    const value = JSON.parse(line) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([key, item]) => NAME.test(key) && ["string", "number", "boolean"].includes(typeof item))
      .map(([key, item]) => [key, String(item).slice(0, 500)]));
  } catch { return {}; }
}

/** 渲染回复 / 任务模板；取不到的变量留空并报告。issues 是本次建的任务：id → 任务号。 */
export function renderSkillReply(
  template: string, params: Record<string, string>, output: Record<string, string>, issues: Record<string, string> = {}
): { text: string; missing: string[] } {
  const missing: string[] = [];
  const text = template.replace(PLACEHOLDER, (_, name: string) => {
    const value = name.startsWith("output.") ? output[name.slice(7)] : name.startsWith("issue.") ? issues[name.slice(6)] : params[name];
    if (value === undefined || value === "") { missing.push(name); return ""; }
    return value;
  });
  return { text, missing };
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./=:@%+,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseTrigger(value: unknown): SkillActions["trigger"] {
  const input = object(value, "trigger");
  const summary = text(input.summary, "trigger.summary", 200);
  const people = list(input.people ?? [], "trigger.people", 0, 50).map((item, index) => {
    const person = object(item, `trigger.people[${index}]`);
    return { source: text(person.source, "trigger.people.source", 64), sender_key: text(person.sender_key, "trigger.people.sender_key", 256), label: optionalText(person.label, 100) };
  });
  const chats = list(input.chats ?? [], "trigger.chats", 0, 50).map((item, index) => {
    const chat = object(item, `trigger.chats[${index}]`);
    const id = Number(chat.id);
    if (!Number.isSafeInteger(id) || id <= 0) fail(`trigger.chats[${index}].id 必须是会话 id`);
    return { id, label: optionalText(chat.label, 100) };
  });
  if (people.length === 0 && chats.length === 0) fail("trigger 必须写明可以触发的人或会话");
  return { summary, people, chats };
}

function parseParams(value: unknown): Record<string, SkillParam> {
  const input = value === undefined ? {} : object(value, "params");
  const entries = Object.entries(input);
  if (entries.length > 10) fail("params 最多 10 个");
  return Object.fromEntries(entries.map(([name, raw]) => {
    if (!NAME.test(name) || name === "skill_dir" || name === "output") fail(`参数名 ${name} 不合法`);
    const param = object(raw, `params.${name}`);
    const result: SkillParam = { description: optionalText(param.description, 200) };
    if (param.enum !== undefined) {
      const values = list(param.enum, `params.${name}.enum`, 1, 50).map((item) => typeof item === "string" && safeTextValue(item) ? item : fail(`params.${name}.enum 的取值不安全`));
      result.enum = values;
    }
    if (param.pattern !== undefined) {
      const pattern = text(param.pattern, `params.${name}.pattern`, 128);
      if (!pattern.startsWith("^") || !pattern.endsWith("$")) fail(`params.${name}.pattern 必须以 ^ 开头、$ 结尾`);
      try { new RegExp(pattern, "u"); } catch { fail(`params.${name}.pattern 不是合法的正则`); }
      result.pattern = pattern;
    }
    if (!result.enum && !result.pattern) fail(`参数 ${name} 必须给 enum 或 pattern`);
    return [name, result];
  }));
}

function parseCommand(value: unknown, index: number, params: Record<string, SkillParam>): SkillCommand {
  const input = object(value, `commands[${index}]`);
  const id = text(input.id, `commands[${index}].id`, 32);
  if (!NAME.test(id)) fail(`commands[${index}].id 不合法`);
  const argv = list(input.argv, `commands[${index}].argv`, 1, 32).map((item) => text(item, `commands[${index}].argv`, 256));
  if (placeholders(argv[0]!).length) fail(`commands[${index}] 的程序名不能用参数`);
  const program = argv[0]!.split("/").at(-1)!;
  const templated = argv.some((arg) => placeholders(arg).length > 0);
  if (templated && INTERPRETERS.has(program) && argv.some((arg) => INLINE_CODE_FLAGS.has(arg))) fail(`commands[${index}] 不能把参数传给解释器的内联代码`);
  for (const arg of argv) for (const name of placeholders(arg)) if (!(name in params)) fail(`commands[${index}] 引用了未声明的参数 ${name}`);
  const cwd = text(input.cwd ?? "~", `commands[${index}].cwd`, 1024);
  if (cwd !== "{skill_dir}" && cwd !== "~" && !cwd.startsWith("~/") && !cwd.startsWith("/")) fail(`commands[${index}].cwd 必须是绝对路径、~/ 开头或 {skill_dir}`);
  if (cwd !== "{skill_dir}" && placeholders(cwd).length) fail(`commands[${index}].cwd 不能用参数`);
  const timeout = input.timeout_seconds === undefined ? 120 : Number(input.timeout_seconds);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT) fail(`commands[${index}].timeout_seconds 须在 1–${MAX_TIMEOUT}`);
  return { id, argv, cwd, timeout_seconds: timeout };
}

const PROJECT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function parseIssue(value: unknown, index: number, params: Record<string, SkillParam>): SkillIssue {
  const label = `issues[${index}]`;
  const input = object(value, label);
  onlyKeys(input, label, ["id", "project", "provider", "title", "body", "acceptance", "start"], { project_id: "project" });
  const id = text(input.id, `${label}.id`, 32);
  if (!NAME.test(id)) fail(`${label}.id 不合法`);
  const project = text(input.project, `${label}.project`, 64);
  if (!PROJECT_ID.test(project)) fail(`${label}.project 必须写死一个已登记的项目 id，不能用参数`);
  const provider = input.provider === undefined || input.provider === "" ? "" : input.provider;
  if (provider !== "" && provider !== "codex" && provider !== "claude") fail(`${label}.provider 只能是 codex 或 claude`);
  const fields = { title: text(input.title, `${label}.title`, 120), body: text(input.body, `${label}.body`, 4000), acceptance: text(input.acceptance, `${label}.acceptance`, 1000) };
  for (const [field, template] of Object.entries(fields)) {
    for (const name of placeholders(template)) {
      if (name.startsWith("output.") ? !NAME.test(name.slice(7)) : !(name in params)) fail(`${label}.${field} 引用了未声明的变量 ${name}`);
    }
  }
  if (input.start !== undefined && typeof input.start !== "boolean") fail(`${label}.start 只能是 true 或 false`);
  return { id, project, provider: provider as SkillIssue["provider"], ...fields, start: input.start !== false };
}

function parseReply(value: unknown, index: number, params: Record<string, SkillParam>, issueIds: Set<string> = new Set()): SkillReply {
  const input = object(value, `replies[${index}]`);
  const id = text(input.id, `replies[${index}].id`, 32);
  if (!NAME.test(id)) fail(`replies[${index}].id 不合法`);
  if (input.to !== "requester") fail(`replies[${index}].to 只能是 requester`);
  const template = text(input.template, `replies[${index}].template`, 1000);
  for (const name of placeholders(template)) {
    const ok = name.startsWith("output.") ? NAME.test(name.slice(7)) : name.startsWith("issue.") ? issueIds.has(name.slice(6)) : name in params;
    if (!ok) fail(`replies[${index}] 引用了未声明的变量 ${name}`);
  }
  return { id, to: "requester", template };
}

function parseLimits(value: unknown): SkillActions["limits"] {
  const input = value === undefined ? {} : object(value, "limits");
  const cap = input.daily_cap === undefined || input.daily_cap === null ? null : Number(input.daily_cap);
  if (cap !== null && (!Number.isInteger(cap) || cap < 1 || cap > 100)) fail("limits.daily_cap 须在 1–100");
  return { on_duty_only: input.on_duty_only === true, daily_cap: cap };
}

function onlyKeys(input: Record<string, unknown>, label: string, allowed: string[], hints: Record<string, string> = {}): void {
  const unknown = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknown.length) fail(`${label} 有不认识的字段 ${unknown.map((key) => hints[key] ? `${key}（应为 ${hints[key]}）` : key).join("、")}`);
}

function placeholders(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => match[1]!).filter((name) => name !== "skill_dir");
}

function safeValue(value: string): boolean {
  return SAFE_VALUE.test(value) && !value.startsWith("-") && !value.includes("..");
}

function safeTextValue(value: string): boolean {
  return SAFE_TEXT_VALUE.test(value) && value.trim() === value && !value.startsWith("-");
}

/** 出现在任一命令 argv 里的参数名（cwd 不能用参数，见 parseCommand）。 */
function commandParams(actions: Pick<SkillActions, "commands">): Set<string> {
  return new Set(actions.commands.flatMap((command) => command.argv.flatMap(placeholders)));
}

function object(value: unknown, label: string): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail(`${label} 必须是对象`);
}

function list(value: unknown, label: string, min: number, max: number): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${label} 必须是 ${min}–${max} 项的数组`);
  return value as unknown[];
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\r]/.test(value)) fail(`${label} 必须是不超过 ${max} 字的文字`);
  return (value as string).trim();
}

function optionalText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
