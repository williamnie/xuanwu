import type { RemoteNode } from "../db/repositories/nodes.ts";
import { cleanString } from "../util/values.ts";
import type { NodeHub } from "./hub.ts";

export type NativeTerminalView = {
  provider_id: string;
  mode: string;
  session_id: string;
  pane_id: string;
  cwd: string;
  busy: boolean;
  adopted: boolean;
};

export type NodeNativeTerminals = {
  online: boolean;
  /** 节点版本过旧、不支持实时查询的原生终端 provider。 */
  unsupported: string[];
  errors: Array<{ provider_id: string; error: string }>;
  terminals: NativeTerminalView[];
};

const NATIVE_MODES = new Set(["herdr"]);
const READ_TIMEOUT_MS = 10_000;

/**
 * 实时读取节点上原生终端模式 provider 持有的终端（hello 只在连接时上报，不能反映当前 pane）。
 * 只投影展示所需字段，不转发节点返回的其他状态。
 */
export async function readNodeNativeTerminals(hub: NodeHub, node: Pick<RemoteNode, "id" | "info">): Promise<NodeNativeTerminals> {
  const result: NodeNativeTerminals = { online: hub.isOnline(node.id), unsupported: [], errors: [], terminals: [] };
  const providers = node.info.providers.filter((provider) => NATIVE_MODES.has(provider.mode ?? ""));
  if (!result.online) return result;
  await Promise.all(providers.map(async (provider) => {
    if (!(provider.read_methods ?? []).includes("runtimeStatus")) { result.unsupported.push(provider.id); return; }
    try {
      const status = await hub.request(node.id, "provider.read", { args: [], method: "runtimeStatus", providerId: provider.id }, READ_TIMEOUT_MS) as Record<string, any> | null;
      const native = status?.native_terminal;
      const sessions = Array.isArray(native?.sessions) ? native.sessions.slice(0, 64) : [];
      for (const session of sessions) {
        const sessionId = cleanString(session?.session_id);
        if (sessionId === "") continue;
        result.terminals.push({
          provider_id: provider.id,
          mode: cleanString(native?.mode).slice(0, 32) || provider.mode || "",
          session_id: sessionId.slice(0, 64),
          pane_id: cleanString(session?.pane_id).slice(0, 128),
          cwd: cleanString(session?.cwd).slice(0, 1024),
          busy: session?.busy === true,
          adopted: session?.adopted === true
        });
      }
    } catch (error) {
      result.errors.push({ provider_id: provider.id, error: error instanceof Error ? error.message.slice(0, 256) : "node request failed" });
    }
  }));
  return result;
}
