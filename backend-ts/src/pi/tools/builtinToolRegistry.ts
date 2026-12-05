import type { RunnerDatabase } from "../../db/database.ts";
import { INBOX_REVIEW_TOOL_NAMES, PROACTIVE_TOOL_NAMES, PI_BRAIN_READ_TOOL_NAMES, PI_BRAIN_WRITE_TOOL_NAMES } from "../brain/brainToolNames.ts";
import { createPiProjectTools } from "../../http/pi/piProjectTools.ts";
import { MATTER_READ_TOOL_NAMES, MATTER_TOOL_NAMES } from "../matters/matterTools.ts";
import { OWNER_MATTER_READ_TOOL_NAMES, OWNER_MATTER_TOOL_NAMES } from "../matters/ownerMatterTools.ts";
import type {
  AssistantTool,
  PiRuntimeToolPolicy,
  PiRuntimeToolProfile,
  ToolJsonSchema,
  ToolPermission,
  ToolProvider
} from "./toolProviderEnvelope.ts";
import {
  supervisorControlOutputSchema,
  SUPERVISOR_CONTROL_DANGEROUS_TOOL_NAMES,
  SUPERVISOR_CONTROL_READ_TOOL_NAMES,
  SUPERVISOR_CONTROL_TOOL_NAMES
} from "../supervisor/supervisorControlContracts.ts";
import { PI_LOCAL_WORKSPACE_TOOL_NAMES } from "./localWorkspaceTools.ts";
import { SKILL_LIBRARY_READ_TOOLS } from "./skillLibraryContracts.ts";

import { createWebSearchTool } from "./webSearch/tool.ts";

export const RUNNER_BUILTIN_PROVIDER_ID = "runner-builtin";
const PRIMITIVE_READ_TOOL_NAMES = ["read", "grep", "find", "ls"] as const;
const READ_TOOL_NAMES = new Set<string>([
  "web_search",
  "playbook_read",
  ...SKILL_LIBRARY_READ_TOOLS,
  ...PRIMITIVE_READ_TOOL_NAMES,
  "agent_catalog_list",
  "issue_list",
  "issue_status_summary",
  "issue_execution_status",
  "issue_read",
  "issue_state_diagnose",
  "issue_completion_watch_list",
  "schedule_list",
  "repo_search",
  "repo_read_excerpt",
  "repo_tree",
  "project_status",
  "project_list",
  "runner_settings_read",
  "session_list",
  "session_read_summary",
  "skill_list",
  "skill_read",
  "skill_recommend",
  "mcp_registry_list",
  "mcp_capability_read",
  "mcp_requirement_recommend",
  "mcp_resource_list",
  "mcp_resource_read",
  "memory_search",
  "notification_preference_read",
  ...PI_BRAIN_READ_TOOL_NAMES,
  ...MATTER_READ_TOOL_NAMES, ...OWNER_MATTER_READ_TOOL_NAMES,
  ...SUPERVISOR_CONTROL_READ_TOOL_NAMES
]);
const DANGEROUS_TOOL_NAMES = new Set<string>([
  "issue_delete",
  "runner_settings_update",
  "system_restart",
  ...SUPERVISOR_CONTROL_DANGEROUS_TOOL_NAMES
]);
const SUPERVISOR_CONTROL_TOOLS = new Set<string>(SUPERVISOR_CONTROL_TOOL_NAMES);
const LOCAL_WORKSPACE_TOOLS = new Set<string>(PI_LOCAL_WORKSPACE_TOOL_NAMES);
/**
 * 对话里常驻的工具：个人助理每天会用到的（含建提醒/定时的 schedule_create）。其余工具（查看/取消定时、完成提醒、工作区写文件、批量建 issue、
 * 通知偏好、记忆修改、Soul / 技能候选提案等）照常注册、照常授权，用 capability_search 找到后经
 * capability_invoke 调用。常驻工具的定义每次请求都会发给模型，名单变长会挤占上下文。
 */
const CHAT_BOOTSTRAP_TOOLS = new Set([
  "web_search",
  "skill_use",
  "project_status", "project_list",
  "issue_list", "issue_status_summary", "issue_execution_status", "issue_read",
  "issue_create_proposal", "issue_enqueue_proposal", "schedule_create", "issue_status_update",
  "session_read_summary", "work_read",
  "repo_search", "repo_read_excerpt", "repo_tree",
  "memory_search", "memory_remember",
  "host_shell", "playbook_read",
  ...OWNER_MATTER_TOOL_NAMES, "skill_run",
  ...PI_BRAIN_READ_TOOL_NAMES, ...PI_BRAIN_WRITE_TOOL_NAMES
]);
/** 对话常驻的 SDK 基础工具：只留 read（读技能文件）；grep / find / ls 用 host_shell 或按需搜索。 */
const CHAT_PRIMITIVE_TOOL_NAMES = new Set<string>(["read"]);
const REVIEW_TOOLS = new Set([
  "project_status", "project_list", "issue_list", "issue_status_summary", "issue_execution_status", "issue_read",
  "project_create", "workspace_make_directory", "workspace_write_file", "manual_context_intake",
  "session_list", "session_read_summary", "repo_search", "repo_read_excerpt", "repo_tree",
  "work_list", "work_read", "run_list", "run_read", "memory_search", "memory_remember", "skill_list", "skill_read"
]);
const ACCEPTANCE_TOOLS = new Set([
  "issue_read", "session_read_summary", "repo_search", "repo_read_excerpt", "repo_tree"
]);
const RECOVERY_TOOLS = new Set([
  "issue_read", "issue_state_diagnose", "session_read_summary", "project_status", "memory_search"
]);
const INBOX_REVIEW_TOOLS = new Set<string>(INBOX_REVIEW_TOOL_NAMES);
const PROACTIVE_TOOLS = new Set<string>(PROACTIVE_TOOL_NAMES);
const MAIN_TOOLS = new Set<string>(MATTER_TOOL_NAMES);
const MANAGER_CYCLE_TOOLS = new Set([
  "project_status", "issue_list", "issue_status_summary", "issue_execution_status", "issue_read",
  "issue_comment", "issue_enqueue_next_triage", "issue_enqueue_batch_triage", "issue_state_diagnose",
  "work_list", "work_read", "work_control", "run_list", "run_read",
  "memory_search", "memory_remember", "memory_update", "memory_forget", "review_workflow_request", "report_workflow_request", "notify_user", "host_shell"
]);
const TOOL_ALIASES: Record<string, string[]> = {
  session_steer_proposal: ["继续用户自己开的 Codex 会话", "继续用户自己开的 Claude 会话", "在原会话里继续", "own_session", "continue desktop session"],
  mcp_install_propose: ["安装 MCP", "接入 MCP", "添加 MCP server", "install mcp server", "connect mcp", "装一个 MCP"],
  standing_instruction: ["以后这种你直接做", "以后不用问我", "以后都先问我", "以后这种不用管", "撤销直接做", "做错了以后先问", "from now on just do it", "stop asking me", "standing instruction"],
  skill_install: ["安装技能", "install skill", "添加 skill", "安装 skills"],
  skill_manage: ["更新技能", "卸载技能", "启用技能", "停用技能", "回滚技能", "update uninstall enable disable skill"],
  skill_verify: ["验证技能", "test skill", "检查技能依赖"],
  agent_catalog_list: [
    "list code agents and agent profiles",
    "available code agents",
    "有哪些 code agent",
    "可用的 code agent",
    "代理列表"
  ],
  issue_completion_watch_cancel: ["cancel completion notification", "取消完成提醒", "取消结果通知"],
  issue_completion_watch_create: [
    "issue completion watch notification",
    "create a completion notification watch",
    "completion notification",
    "完成提醒",
    "结果通知",
    "有结果通知我"
  ],
  issue_completion_watch_list: ["list completion notifications", "查看完成提醒", "查看结果通知"],
  schedule_create: [
    "remind me", "reminder", "set a reminder", "提醒我", "定时提醒", "到点提醒", "到点叫我", "建提醒",
    "schedule an issue later", "定时执行", "延后执行", "稍后执行", "明天再做", "到点开始",
    "recurring schedule", "cron", "每天", "每周", "每小时", "定期", "周期任务", "定时任务"
  ],
  schedule_list: ["list schedules", "查看定时任务", "有哪些定时", "定时任务状态"],
  schedule_cancel: ["cancel schedule", "取消定时", "删除定时任务", "不用定时了"],
  issue_status_summary: ["unfinished issue count", "issue count", "未完成 issue 数量", "还有多少 issue 没做"],
  notification_preference_read: ["read notification preferences", "查看通知设置"],
  notify_user: ["notify the user", "contact the user", "告诉用户", "通知我", "找用户"],
  notification_preference_update: ["update notification preferences", "修改通知设置"]
};

export function listBuiltinToolProviders(): ToolProvider[] {
  return [{
    audit: { redact: [] },
    description: "Builtin Supervisor and Runner tools exposed by the local runtime.",
    id: RUNNER_BUILTIN_PROVIDER_ID,
    kind: "builtin",
    metadata: { builtin: true },
    name: "Runner builtin",
    status: "enabled"
  }];
}

export function listBuiltinAssistantTools(): AssistantTool[] {
  return [...primitiveReadTools(), ...piActionTools()].sort(compareTools);
}

function piActionTools(): AssistantTool[] {
  const tools = [...createPiProjectTools({} as RunnerDatabase), createWebSearchTool({} as RunnerDatabase)];
  return tools.map((tool) => {
    const permission = builtinToolPermission(tool.name);
    return {
      audit: SUPERVISOR_CONTROL_TOOLS.has(tool.name) || LOCAL_WORKSPACE_TOOLS.has(tool.name)
        ? { category: "supervisor_domain_control", redact: [], retention: "extended", tags: [permission] }
        : { redact: [] },
      description: tool.description,
      input_schema: plainSchema(tool.parameters),
      metadata: {
        builtin: true,
        label: tool.label ?? tool.name,
        risk_level: toolRiskLevel(permission),
        xuanwu_runtime: runtimePolicy(tool.name, permission)
      },
      name: tool.name,
      output_schema: supervisorControlOutputSchema(tool.name) ?? { type: "object" },
      permission,
      provider_id: RUNNER_BUILTIN_PROVIDER_ID
    };
  });
}

function primitiveReadTools(): AssistantTool[] {
  return PRIMITIVE_READ_TOOL_NAMES.map((name) => ({
    audit: { redact: [] },
    description: primitiveDescription(name),
    input_schema: primitiveSchema(name),
    metadata: {
      builtin: true,
      label: name,
      risk_level: "low",
      xuanwu_runtime: runtimePolicy(name, "read")
    },
    name,
    output_schema: { type: "object" },
    permission: "read",
    provider_id: RUNNER_BUILTIN_PROVIDER_ID
  }));
}

function builtinToolPermission(name: string): ToolPermission {
  if (DANGEROUS_TOOL_NAMES.has(name)) return "dangerous";
  return READ_TOOL_NAMES.has(name) ? "read" : "write";
}

function toolRiskLevel(permission: ToolPermission): "high" | "low" | "medium" {
  if (permission === "read") return "low";
  if (permission === "dangerous") return "high";
  return "medium";
}

function runtimePolicy(name: string, permission: ToolPermission): PiRuntimeToolPolicy {
  const profiles: PiRuntimeToolProfile[] = [];
  if (CHAT_BOOTSTRAP_TOOLS.has(name) || CHAT_PRIMITIVE_TOOL_NAMES.has(name)) profiles.push("chat");
  if (REVIEW_TOOLS.has(name) || PRIMITIVE_READ_TOOL_NAMES.includes(name as never)) profiles.push("review");
  if (ACCEPTANCE_TOOLS.has(name) || PRIMITIVE_READ_TOOL_NAMES.includes(name as never)) profiles.push("acceptance");
  if (RECOVERY_TOOLS.has(name) || PRIMITIVE_READ_TOOL_NAMES.includes(name as never)) profiles.push("recovery");
  if (MANAGER_CYCLE_TOOLS.has(name) || PRIMITIVE_READ_TOOL_NAMES.includes(name as never)) profiles.push("manager_cycle");
  if (INBOX_REVIEW_TOOLS.has(name)) profiles.push("inbox_review");
  if (PROACTIVE_TOOLS.has(name)) profiles.push("proactive");
  if (MAIN_TOOLS.has(name)) profiles.push("main");
  return {
    aliases: TOOL_ALIASES[name] ?? [],
    family: toolFamily(name),
    profiles,
    risk_level: toolRiskLevel(permission)
  };
}

function toolFamily(name: string): string {
  if (name.startsWith("issue_completion_watch_")) return "issue.notification";
  if (name.startsWith("notification_preference_")) return "notification.preference";
  const prefix = name.split("_", 1)[0] ?? "";
  return prefix || "uncategorized";
}

function primitiveDescription(name: string): string {
  if (name === "read") return "Read a bounded file excerpt through Supervisor runtime.";
  if (name === "grep") return "Search text through Supervisor runtime.";
  if (name === "find") return "Find files through Supervisor runtime.";
  return "List directory entries through Supervisor runtime.";
}

function primitiveSchema(name: string): ToolJsonSchema {
  if (name === "grep") return objectSchema({ pattern: { type: "string" }, path: { type: "string" } }, ["pattern"]);
  if (name === "find") return objectSchema({ name: { type: "string" }, path: { type: "string" } });
  return objectSchema({ path: { type: "string" } }, ["path"]);
}

function objectSchema(properties: Record<string, unknown>, required: string[] = []): ToolJsonSchema {
  return { additionalProperties: false, properties, required, type: "object" };
}

function plainSchema(value: unknown): ToolJsonSchema {
  try {
    return JSON.parse(JSON.stringify(value ?? {}));
  } catch {
    return {};
  }
}

function compareTools(left: AssistantTool, right: AssistantTool): number {
  return left.name.localeCompare(right.name);
}
