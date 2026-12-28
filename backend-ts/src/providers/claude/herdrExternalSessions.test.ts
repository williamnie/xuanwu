import { afterEach, expect, test } from "bun:test";
import { createServer } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs } from "../../testing/harness.ts";
import { ClaudeHerdrProvider } from "./herdrProvider.ts";
import type { ProviderEvent } from "../types.ts";
import { until } from "../../../test-support/sharedFixtures.ts";

const directory = useTempDirs("herdr-external-");
const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
test("finds the external user's session over a Unix socket; waits for a new Stop AND idle, never resumes it", async () => {
  const cwd = await directory(), socketPath = join(cwd, "herdr.sock"), id = crypto.randomUUID();
  let state = "idle", stopped = "", prompted = "", inputs = 0;
  const server = createServer(socket => socket.on("data", bytes => {
    const request = JSON.parse(bytes.toString().trim());
    const agent = { pane_id: "w9:p2", agent_session: { agent: "claude", value: id }, agent_status: state };
    let result: unknown;
    if (request.method === "agent.list") result = { agents: [agent] };
    else if (request.method === "agent.get") { expect(request.params.target).toBe("w9:p2"); result = { agent }; }
    else if (request.method === "agent.prompt") { inputs++; prompted = new Date().toISOString(); state = "working"; result = { accepted: true }; }
    else throw new Error(`unexpected herdr method ${request.method}`);
    socket.end(JSON.stringify({ id: request.id, result }) + "\n");
  }));
  await new Promise<void>(resolve => server.listen(socketPath, resolve));
  cleanups.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  class FixtureProvider extends ClaudeHerdrProvider {
    override async readSession(): Promise<any> { return { cwd, turns: [{ id: "native", items: [{ type: "agentMessage", text: "native reply" }] }] }; }
  }
  const provider = new FixtureProvider({ command: "claude", cwd, env: {}, timeoutMs: 2000 }, {
    probe: () => ({ ready: true, socket: socketPath, version: "0.9.5", claude: "claude", curl: "curl" }),
    pollMs: 5, idleCloseMs: 0,
    rpc: async () => { throw new Error("must use user's explicitly addressed socket"); },
    external: { sockets: async () => [socketPath], stop: async () => ({ stop_at: stopped, prompt_at: prompted }) }
  });
  cleanups.push(() => provider.stop());
  const target = { agent: "claude" as const, session_id: id, cwd };
  expect(await provider.inspectExternalSession(target)).toMatchObject({ can_reply: true, delivery: "live", busy: false });
  const events: ProviderEvent[] = [];
  const refused = await provider.sendExternalSessionMessage({ sessionId: id, cwd, prompt: "no changes", reasoningEffort: "high" }).catch(error => error.message);
  expect(refused).toContain("原会话已经打开");
  await provider.sendExternalSessionMessage({ sessionId: id, cwd, prompt: "native test", onEvent: event => events.push(event) });
  state = "idle";
  await Bun.sleep(20);
  expect(events.some(event => event.type === "done")).toBe(false);
  state = "working"; stopped = new Date().toISOString();
  await Bun.sleep(20);
  expect(events.some(event => event.type === "done")).toBe(false);
  state = "blocked";
  await until(() => events.some(event => event.raw?.method === "herdr/permission_request"));
  state = "working";
  await until(() => events.some(event => event.raw?.method === "approval/resolved"));
  state = "idle";
  await until(() => events.some(event => event.type === "done"));
  expect(events.filter(event => event.raw?.method === "herdr/permission_request")).toHaveLength(1);
  expect(events.filter(event => event.type === "text").at(-1)?.text).toBe("native reply");
  expect(inputs).toBe(1);
  await expect(provider.sendExternalSessionMessage({ sessionId: id, cwd, prompt: "/exit" })).rejects.toThrow("普通文字");
  await expect(provider.sendExternalSessionMessage({ sessionId: id, cwd, prompt: "text\u001b[5~" })).rejects.toThrow("普通文字");
  expect(inputs).toBe(1);
});

test("absent external pane resumes the exact history in xuanwu, with no fresh fallback or permission bypass, keeping native permissions", async () => {
  const cwd = await directory(), id = crypto.randomUUID();
  let url = "", token = "", settings = "", command = "", state = "idle";
  const events: ProviderEvent[] = [];
  const hook = async (name: string, extra = {}) => {
    const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ session_id: id, hook_event_name: name, ...extra }) });
    expect(response.status).toBe(200);
    return await response.json() as Record<string, any>;
  };
  const provider = new ClaudeHerdrProvider({ command: "claude", cwd, env: {}, timeoutMs: 2000 }, {
    probe: () => ({ ready: true, socket: "/xuanwu-test", version: "0.9.5", claude: "claude", curl: Bun.which("curl")! }),
    pollMs: 5, idleCloseMs: 0,
    external: { sockets: async () => [] },
    rpc: async (method, params) => {
      if (method === "agent.list") return { agents: [] };
      if (method === "workspace.create") return { root_pane: { pane_id: "w1:p1" } };
      if (method === "pane.send_input") {
        command = String(params.text);
        settings = /'--settings' '([^']+)'/.exec(command)![1]!;
        const config = await readFile(join(settings, "../curl.conf"), "utf8");
        url = /url = "([^"]+)"/.exec(config)![1]!;
        token = /Bearer ([^"]+)/.exec(config)![1]!;
        await hook("SessionStart");
      }
      if (method === "agent.get") return { agent: { agent_session: { value: id }, agent_status: state } };
      if (method === "agent.prompt") { state = "working"; await hook("UserPromptSubmit"); }
      return { ok: true };
    }
  });
  cleanups.push(() => provider.stop());
  expect(await provider.inspectExternalSession({ agent: "claude", session_id: id, cwd })).toMatchObject({ delivery: "resume" });
  const result = await provider.sendExternalSessionMessage({ sessionId: id, cwd, prompt: "resume test", model: "sonnet", reasoningEffort: "high", onEvent: event => events.push(event) });
  expect(result.provider_session_id).toBe(id);
  expect(command).toContain(`'--resume' '${id}'`);
  expect(command).toContain("'--model' 'sonnet' '--effort' 'high'");
  expect(command).not.toMatch(/--session-id|bypass|acceptEdits|danger/);
  // 你自己的会话保留原生权限：玄武不拦工具调用，Claude 自己要问时交给 App / 桌宠作答。
  expect(await hook("PreToolUse", { tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "rm -rf build" } })).toEqual({});
  const asked = hook("PermissionRequest", { tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "rm -rf build" } });
  await until(() => events.some(event => event.approvalPrompt));
  const prompt = events.find(event => event.approvalPrompt)!.approvalPrompt!;
  expect(prompt.detail).toBe("rm -rf build");
  await provider.resolveApproval(prompt.id, { decision: "approve", option: "allow_once" });
  expect((await asked).hookSpecificOutput).toEqual({ hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
  await hook("Stop", { last_assistant_message: "resumed reply" });
  await Bun.sleep(20);
  expect(events.some(event => event.type === "done")).toBe(false);
  state = "idle";
  await until(() => events.some(event => event.type === "done"));
});
