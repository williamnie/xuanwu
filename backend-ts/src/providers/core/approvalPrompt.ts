/**
 * 各 code agent 原生授权请求的统一形状：干什么、给哪些选项、几时作废。
 * 选项沿用 agent 自己的语义（Claude 权限建议、Codex acceptForSession / execpolicy、agy ACP 选项），
 * 玄武只负责把它们摆到 App / 桌宠上，再把用户挑的那个原样交回去。文案在中心按语言生成。
 */
export const APPROVAL_OPTION_KINDS = ["allow_once", "allow_session", "allow_always", "deny"] as const;
export type ApprovalOptionKind = (typeof APPROVAL_OPTION_KINDS)[number];
/** rule：「以后都允许」具体放开什么（如 `Bash(git status:*)`、`git status`），没有就不写。 */
export type ApprovalOption = { id: string; kind: ApprovalOptionKind; rule?: string };
export type ApprovalPrompt = {
  id: string;
  /** 工具或动作：Bash / Edit / command / file_change …… */
  tool: string;
  /** 命令、路径或输入摘要，已脱敏。 */
  detail: string;
  options: ApprovalOption[];
  /** agent 端到点自动拒绝的时间；没有超时的 agent 不给。 */
  expires_at?: string;
};

const MAX_DETAIL = 600;
const MAX_RULE = 200;

export function isApprovalPrompt(value: unknown): value is ApprovalPrompt {
  if (!value || typeof value !== "object") return false;
  const prompt = value as Record<string, unknown>;
  return typeof prompt.id === "string" && prompt.id.length > 0 && prompt.id.length <= 400
    && typeof prompt.tool === "string" && prompt.tool.length <= 200
    && typeof prompt.detail === "string" && prompt.detail.length <= MAX_DETAIL + 1
    && (prompt.expires_at === undefined || typeof prompt.expires_at === "string" && !Number.isNaN(Date.parse(prompt.expires_at)))
    && Array.isArray(prompt.options) && prompt.options.length > 0 && prompt.options.length <= 8
    && prompt.options.every(isApprovalOption);
}

function isApprovalOption(value: unknown): value is ApprovalOption {
  if (!value || typeof value !== "object") return false;
  const option = value as Record<string, unknown>;
  return typeof option.id === "string" && option.id.length > 0 && option.id.length <= 200
    && (APPROVAL_OPTION_KINDS as readonly string[]).includes(String(option.kind))
    && (option.rule === undefined || typeof option.rule === "string" && option.rule.length <= MAX_RULE);
}

export function approvalPrompt(input: { id: string; tool: string; detail: string; options: ApprovalOption[]; timeoutMs?: number; now?: number }): ApprovalPrompt {
  const detail = input.detail.length > MAX_DETAIL ? `${input.detail.slice(0, MAX_DETAIL)}…` : input.detail;
  return {
    id: input.id, tool: input.tool.slice(0, 200), detail,
    options: input.options.map((option) => option.rule ? { ...option, rule: option.rule.slice(0, MAX_RULE) } : option),
    ...(input.timeoutMs ? { expires_at: new Date((input.now ?? Date.now()) + input.timeoutMs).toISOString() } : {})
  };
}

/** 用户点的选项；没带 option 的旧调用按 approve / deny 处理。 */
export function chosenOption(prompt: Pick<ApprovalPrompt, "options">, decision: { decision: string; option?: string }): ApprovalOption | undefined {
  if (decision.option) return prompt.options.find((option) => option.id === decision.option);
  const approved = ["approve", "approved", "allow", "accept", "yes"].includes(decision.decision.trim().toLowerCase());
  return prompt.options.find((option) => approved ? option.kind === "allow_once" : option.kind === "deny");
}
