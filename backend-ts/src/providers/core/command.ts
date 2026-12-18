import { isExecutable } from "../../util/fs.ts";
import { whichOnPath } from "../../util/userBin.ts";

type CommandDetection = {
  installed: boolean;
  path?: string;
  reason?: string;
};

/** 只探测 argv[0]，不执行 shell，也不展开不可信参数。 */
export function detectProviderCommand(command: unknown): CommandDetection {
  const configured = typeof command === "string" ? command.trim() : "";
  // Provider SDK 配置通常是一个 executable path。先按完整路径探测，避免把
  // `/Users/.../Application Support/...` 错拆成 `/Users/.../Application`。
  if (configured.includes("/") && isExecutable(configured)) {
    return { installed: true, path: configured };
  }
  const executable = firstArgument(configured);
  if (executable === "") return { installed: false, reason: "provider command is empty" };
  const path = executable.includes("/") ? (isExecutable(executable) ? executable : "") : (whichOnPath(executable) ?? "");
  return path
    ? { installed: true, path }
    : { installed: false, reason: `provider executable ${JSON.stringify(executable)} was not found` };
}

function firstArgument(command: string): string {
  const match = command.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/)?.[0] ?? "";
  if ((match.startsWith('"') && match.endsWith('"')) || (match.startsWith("'") && match.endsWith("'"))) {
    return match.slice(1, -1);
  }
  return match;
}
