import { describe, expect, test } from "bun:test";
import { normalizeNodeInfo, type RemoteNode } from "../db/repositories/nodes.ts";
import { asProviderId, type ExecutorProvider } from "../providers/types.ts";
import type { NodeHub } from "./hub.ts";
import { readNodeNativeTerminals } from "./nativeTerminals.ts";
import { nodeProviderInfo } from "./nodeExecutor.ts";
import { catalogForRemoteNode } from "./providerCatalog.ts";

const herdrStatus = {
  ready: true, mode: "herdr", version: "0.9.5", active_sessions: 1, api_key_configured: false,
  native_terminal: { mode: "herdr", persistent: true, sessions: [{ session_id: "s-1", pane_id: "w1:p1", cwd: "/repo", busy: true, adopted: true, secret: "x" }] }
};

function node(providers: unknown[]): Pick<RemoteNode, "id" | "info" | "name"> {
  return { id: "n1", name: "mac", info: normalizeNodeInfo({ providers }) };
}

function hub(online: boolean, respond: (params: any) => unknown): NodeHub {
  return { isOnline: () => online, request: async (_id: string, _method: string, params: unknown) => respond(params) } as unknown as NodeHub;
}

describe("remote herdr native terminals", () => {
  test("nodes report the provider mode and the runtimeStatus read method in hello", () => {
    const provider = { id: asProviderId("claude"), capabilities: ["issue_execution"], run: async () => ({}), runtimeStatus: () => herdrStatus } as unknown as ExecutorProvider;
    const [info] = nodeProviderInfo({ claude: provider });
    expect(info).toMatchObject({ id: "claude", mode: "herdr", read_methods: ["runtimeStatus"] });
    expect(normalizeNodeInfo({ providers: [info] }).providers[0]?.mode).toBe("herdr");
    expect(normalizeNodeInfo({ providers: [{ ...info, mode: "<script>" }] }).providers[0]?.mode).toBeUndefined();
  });

  test("the hub catalog labels herdr providers as the native terminal", () => {
    const remote = node([{ id: "claude", ready: true, capabilities: ["issue_execution"], mode: "herdr" }]) as RemoteNode;
    expect(catalogForRemoteNode(remote, true)[0]?.label).toContain("herdr");
  });

  test("reads live panes from herdr providers only, projecting display fields", async () => {
    const calls: any[] = [];
    const remote = node([
      { id: "claude", ready: true, capabilities: ["issue_execution"], mode: "herdr", read_methods: ["runtimeStatus"] },
      { id: "codex", ready: true, capabilities: ["issue_execution"], mode: "app", read_methods: ["runtimeStatus"] }
    ]);
    const view = await readNodeNativeTerminals(hub(true, (params) => { calls.push(params); return herdrStatus; }), remote);
    expect(calls).toEqual([{ args: [], method: "runtimeStatus", providerId: "claude" }]);
    expect(view.terminals).toEqual([{ provider_id: "claude", mode: "herdr", session_id: "s-1", pane_id: "w1:p1", cwd: "/repo", busy: true, adopted: true }]);
  });

  test("offline nodes, old nodes and failed reads are reported rather than hidden", async () => {
    const oldNode = node([{ id: "claude", ready: true, capabilities: ["issue_execution"], mode: "herdr", read_methods: ["readSession"] }]);
    expect(await readNodeNativeTerminals(hub(false, () => herdrStatus), oldNode)).toMatchObject({ online: false, terminals: [] });
    expect((await readNodeNativeTerminals(hub(true, () => herdrStatus), oldNode)).unsupported).toEqual(["claude"]);
    const failing = node([{ id: "claude", ready: true, capabilities: ["issue_execution"], mode: "herdr", read_methods: ["runtimeStatus"] }]);
    const view = await readNodeNativeTerminals(hub(true, () => { throw new Error("node request timed out"); }), failing);
    expect(view.errors).toEqual([{ provider_id: "claude", error: "node request timed out" }]);
  });
});
