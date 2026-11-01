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
    : block.is_error !== true ? 0 : null;
  return {
    ...command,
    aggregatedOutput: redactSensitiveText(content),
    exitCode,
    status: background ? "running" : block.is_error || result.interrupted ? "failed" : "completed"
  };
}
