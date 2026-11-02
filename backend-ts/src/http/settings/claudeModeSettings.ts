import type { RunnerConfig } from "../../config/env.ts";
import { readLocalSettingsSync, type RunnerLocalSettings } from "../../config/localSettings.ts";
import { HttpError } from "../errors.ts";

export const CLAUDE_MODES = ["sdk", "cli-fallback", "herdr"] as const;
export type ClaudeMode = (typeof CLAUDE_MODES)[number];

type ClaudeLocal = NonNullable<NonNullable<RunnerLocalSettings["providers"]>["claude"]>;

/**
 * Claude 运行方式：设置页写入 runner-settings.local.json，下次启动生效。
 * 不同模式是不同的 provider 实现（SDK / herdr 原生终端），运行中切换需要重建实例，
 * 因此只区分“当前运行”和“已保存”，不在运行时热切换。
 */
export function claudeModeSettings(config: RunnerConfig | undefined, stateDir: string): Record<string, unknown> {
  const active = activeClaudeMode(config);
  const configured = configuredClaudeMode(stateDir) ?? active;
  return { claude_mode: configured, claude_mode_active: active, claude_modes: CLAUDE_MODES, claude_mode_restart_required: configured !== active };
}

export function requestedClaudeMode(body: Record<string, unknown>): ClaudeMode | undefined {
  if (!Object.prototype.hasOwnProperty.call(body, "claude_mode")) return undefined;
  if ((CLAUDE_MODES as readonly string[]).includes(String(body.claude_mode))) return body.claude_mode as ClaudeMode;
  throw new HttpError(400, "claude_mode 必须是 sdk、cli-fallback 或 herdr");
}

export function withClaudeMode(current: ClaudeLocal | undefined, mode: ClaudeMode | undefined): ClaudeLocal | undefined {
  return mode ? { ...current, mode } : current;
}

export function claudeModeApplyResult(config: RunnerConfig | undefined, mode: ClaudeMode | undefined): string {
  if (!mode) return "unchanged";
  return mode === activeClaudeMode(config) ? "unchanged" : "restart_required";
}

function activeClaudeMode(config: RunnerConfig | undefined): ClaudeMode {
  const mode = config?.providers.claude?.mode;
  return mode === "herdr" || mode === "cli-fallback" ? mode : "sdk";
}

function configuredClaudeMode(stateDir: string): ClaudeMode | undefined {
  try { return readLocalSettingsSync(stateDir).providers?.claude?.mode; } catch { return undefined; }
}
