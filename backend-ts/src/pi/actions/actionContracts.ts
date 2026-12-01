type PiActionRiskContract = "safe" | "confirm" | "high";
type PiActionTargetContract = "issue" | "issue_batch" | "project" | "run" | "session" | "work";
type PiActionResolutionContract = "dispatch" | "inline_current_turn";
type PiActionFreshnessContract = "required" | "domain" | "ttl_only";

type PiActionContract = {
  action_type: string;
  freshness: PiActionFreshnessContract;
  resolution: PiActionResolutionContract;
  risk: PiActionRiskContract;
  runner_chat_authorization: "exact_target" | "none";
  target: PiActionTargetContract;
};

const CONTRACTS: PiActionContract[] = [
  ...["install", "enable", "disable", "update", "rollback", "uninstall"].map(action => contract(`skill.${action}`, "confirm", "project", "ttl_only", "inline_current_turn")),
  contract("agent.executor_assign", "confirm", "issue", "ttl_only"),
  contract("agent.workflow_request", "confirm", "issue", "ttl_only"),
  contract("memory.update", "confirm", "project", "ttl_only", "dispatch", "none"),
  contract("memory.forget", "confirm", "project", "ttl_only", "dispatch", "none"),
  contract("soul.update", "confirm", "project", "ttl_only", "dispatch", "none"),
  contract("host.shell_exec", "high", "project", "ttl_only", "dispatch", "none"),
  // 安装 MCP server 会在本机运行第三方代码或连接远程服务：每次都由用户确认。
  contract("mcp.server.install", "high", "project", "ttl_only", "dispatch", "none"),
  // ADR-XW-0101：候选技能「留下」与按技能办；只经提案执行，执行时重新核对授权。
  contract("skill.candidate.adopt", "confirm", "project", "ttl_only", "dispatch", "none"),
  contract("skill.run", "confirm", "project", "ttl_only", "dispatch", "none"),
  contract("human_review.request", "safe", "issue", "ttl_only", "inline_current_turn"),
  contract("human_review.respond", "confirm", "issue", "required"),
  contract("issue.acceptance_request", "confirm", "issue", "ttl_only"),
  contract("issue.cancel", "confirm", "issue_batch", "required"),
  contract("issue.comment", "safe", "issue", "ttl_only"),
  contract("issue.create", "confirm", "project", "ttl_only"),
  contract("issue.delete", "high", "issue_batch", "required"),
  contract("issue.enqueue", "confirm", "issue", "required"),
  contract("issue.schedule_enqueue", "confirm", "issue", "ttl_only"),
  contract("schedule.cancel", "confirm", "project", "ttl_only"),
  // 提醒到点只通知用户本人，不建 Issue、不对外发消息：对话里点名就直接建。
  contract("reminder.create", "safe", "project", "ttl_only", "dispatch", "none"),
  contract("schedule.recurring_create", "confirm", "project", "ttl_only"),
  contract("issue.state_repair", "confirm", "issue", "domain"),
  contract("issue.status_update", "confirm", "issue_batch", "required"),
  contract("issue_completion_watch.cancel", "confirm", "project", "ttl_only"),
  contract("issue_completion_watch.create", "confirm", "issue_batch", "ttl_only"),
  contract("notification.preference.update", "confirm", "project", "ttl_only"),
  contract("project.create", "confirm", "project", "ttl_only", "inline_current_turn"),
  contract("runner.settings_update", "high", "project", "ttl_only"),
  contract("run.interrupt", "safe", "run", "required"),
  contract("run.resume", "confirm", "run", "required"),
  contract("run.retry", "confirm", "run", "required"),
  contract("session.continue_own", "high", "session", "domain", "inline_current_turn", "none"),
  contract("session.steer", "high", "session", "required"),
  contract("system.restart", "high", "project", "ttl_only"),
  contract("work.cancel", "high", "work", "required"),
  contract("work.create", "confirm", "project", "ttl_only"),
  contract("work.enqueue", "confirm", "work", "required"),
  contract("work.retry", "confirm", "work", "required"),
  contract("work.update", "confirm", "work", "required"),
  contract("workspace.make_directory", "confirm", "project", "ttl_only", "inline_current_turn"),
  contract("workspace.write_file", "confirm", "project", "ttl_only", "inline_current_turn")
];

const BY_TYPE = new Map(CONTRACTS.map((item) => [item.action_type, item]));

export const PI_ACTION_CONTRACTS: readonly PiActionContract[] = Object.freeze(CONTRACTS.map(item => Object.freeze(item)));

export function piActionContract(actionType: string): PiActionContract | undefined {
  return BY_TYPE.get(actionType);
}

/**
 * 用户在自己的对话里点名要做的高风险动作：目标经精确授权后直接执行、事后复述，不再弹确认卡。
 * 玄武自主发起（Supervisor、Guardian 等非对话来源）的同类动作仍需确认。
 * 只收「执行即可复述、不毁数据」的动作；删除、重启、改设置不在此列。
 */
const RUNNER_CHAT_DIRECT_HIGH_RISK_ACTIONS = new Set(["session.steer", "session.continue_own"]);

export function runnerChatDirectHighRiskAction(actionType: string): boolean {
  return RUNNER_CHAT_DIRECT_HIGH_RISK_ACTIONS.has(actionType);
}

export function runnerChatMutationActionTypes(): string[] {
  return CONTRACTS
    .filter((item) => item.runner_chat_authorization === "exact_target")
    .map((item) => item.action_type);
}

function contract(
  action_type: string,
  risk: PiActionRiskContract,
  target: PiActionTargetContract,
  freshness: PiActionFreshnessContract,
  resolution: PiActionResolutionContract = "dispatch",
  runner_chat_authorization: PiActionContract["runner_chat_authorization"] = "exact_target"
): PiActionContract {
  return { action_type, freshness, resolution, risk, runner_chat_authorization, target };
}
