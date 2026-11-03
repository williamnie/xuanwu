import { cleanString, objectValue } from "../../util/values.ts";
import { redactSensitiveText } from "../../util/redact.ts";

// 只关联 SDK 的 tool_use_id；不把模型粘贴的输出当作命令证据。
export function claudeCommandObservation(
  command: Record<string, unknown>, block: Record<string, unknown>, metadata: unknown
): Record<string, unknown> {
  const result = objectValue(metadata);
  const content = Array.isArray(block.content)
    ? block.content.map((part) => cleanString(objectValue(part).text)).filter(Boolean).join("\n")
    : cleanString(block.content);
  const explicit = result.exitCode ?? result.exit_code;
  const background = Boolean(result.backgroundTaskId || result.task_id || result.background);
  // SDK 的成功工具结果代表前台 Bash 已完成；失败不能猜测具体退出码。
  const exitCode = background || result.interrupted === true ? null
    : typeof explicit === "number" && Number.isSafeInteger(explicit) ? explicit
    : block.is_error !== true ? 0 : reportedExitCode(content);
  return {
    ...command,
    aggregatedOutput: redactSensitiveText(content),
    exitCode,
    status: background ? "running" : block.is_error || result.interrupted ? "failed" : "completed"
  };
}

// Claude Code 的 Bash 非零退出只标 is_error，退出码写在结果首行 "Exit code N"；只认这一处，不从正文其他位置猜。
function reportedExitCode(content: string): number | null {
  const match = /^Exit code (\d{1,3})$/m.exec(content.split("\n", 1)[0] ?? "");
  const code = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(code) && code > 0 && code <= 255 ? code : null;
}

/**
 * herdr 模式没有 SDK 流，只能从 PostToolUse / PostToolUseFailure hook 取 Bash 结果；
 * 产出与 SDK 流相同的 commandExecution 项，供完成卡和验收引用（#1018）。
 * 无法确定退出码（后台、被中断、失败文案无 "Exit code N"）时返回 null，不伪造证据。
 */
export function claudeHookCommandObservation(body: Record<string, unknown>): Record<string, unknown> | null {
  if (body.tool_name !== "Bash" || !cleanString(body.tool_use_id)) return null;
  const command = { id: cleanString(body.tool_use_id), type: "commandExecution", command: cleanString(objectValue(body.tool_input).command) };
  const failed = body.hook_event_name === "PostToolUseFailure";
  const response = objectValue(body.tool_response);
  const content = failed
    ? cleanString(body.error).replace(/^Error: /, "")
    : [cleanString(response.stdout), cleanString(response.stderr)].filter(Boolean).join("\n");
  const metadata = failed ? { interrupted: body.is_interrupt === true } : response;
  const item = claudeCommandObservation(command, { content, is_error: failed }, metadata);
  return item.exitCode === null ? null : item;
}
