import type { ProviderRuntimeConfig } from "../config/env.ts";
import type { ProviderRegistry } from "../providers/core/registry.ts";
import { parseClaudeMode, switchClaudeMode } from "../providers/claude/modeSwitch.ts";
import type { NodeCommandHandler } from "./agent.ts";
import { bt } from "../i18n/text.ts";

/**
 * 中心下发的 Claude 运行方式切换：节点空闲时写入节点自己的设置文件并重建实例，
 * 随后重新握手，让中心看到新的 provider 模式。不需要在节点机器上改环境变量或重启。
 */
export function nodeClaudeModeHandlers(input: {
  registry: ProviderRegistry;
  config: ProviderRuntimeConfig | undefined;
  stateDir: string;
}): Record<string, NodeCommandHandler> {
  return {
    "provider.claude_mode": async (params, agent) => {
      const mode = parseClaudeMode((params as { mode?: unknown } | null)?.mode);
      if (!input.config) throw new Error("provider claude is not configured on this node");
      if (agent.hasActiveRuns()) throw new Error(bt("b.nodes.nodeClaudeMode.1"));
      const busy = input.registry.describe("claude" as never).instance?.runtimeStatus?.()?.native_terminal?.sessions.some((s) => s.busy);
      if (busy) throw new Error(bt("b.nodes.nodeClaudeMode.2"));
      const entry = await switchClaudeMode({ registry: input.registry, config: input.config, stateDir: input.stateDir, mode });
      await agent.refreshInfo();
      return { mode, state: entry.state, ...(entry.failure ? { reason: entry.failure.message } : {}) };
    }
  };
}
