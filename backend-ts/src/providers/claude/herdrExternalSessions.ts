import { lstat, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { herdrRequest, type HerdrRpc } from "./herdrTransport.ts";

export type ExternalHerdrPane = { socket: string; pane: string; busy: boolean };
export async function herdrSessionSockets(configured: string): Promise<string[]> {
  const base = join(Bun.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "herdr");
  const sessions = await readdir(join(base, "sessions"), { withFileTypes: true }).catch(() => []);
  const candidates = [configured, join(base, "herdr.sock"), ...sessions.filter(entry => entry.isDirectory()).map(entry => join(base, "sessions", entry.name, "herdr.sock"))];
  const sockets: string[] = [];
  for (const path of new Set(candidates)) if ((await lstat(path).catch(() => null))?.isSocket()) sockets.push(path);
  return sockets;
}

/** Search all explicitly addressed user sessions. Never use the UI-focused pane. */
export async function findExternalHerdrPane(id: string, sockets: string[], rpc = herdrRequest): Promise<ExternalHerdrPane | undefined> {
  let found: ExternalHerdrPane | undefined;
  for (const socket of sockets) {
    const result = await rpc(socket, "agent.list", {}, 3000);
    if (!Array.isArray(result.agents)) throw new Error("无法核验 herdr 会话");
    for (const agent of result.agents) {
      if (agent.agent_session?.value !== id) continue;
      if (agent.agent_session.agent && agent.agent_session.agent !== "claude") continue;
      const pane = agent.pane_id;
      if (typeof pane !== "string" || !pane) throw new Error("无法核验 herdr pane");
      if (found) throw new Error("同一 Claude 会话存在多个 pane，请在电脑上处理");
      found = { socket, pane, busy: !["idle", "done"].includes(agent.agent_status) };
    }
  }
  return found;
}

export async function nativeClaudeStop(id: string): Promise<{ stop_at?: string; prompt_at?: string; cwd?: string }> {
  const dir = Bun.env.XUANWU_AGENT_HOOK_DIR || join(homedir(), ".xuanwu", "agent-hooks");
  const state = await readFile(join(dir, `state-claude-${id}.json`), "utf8").then(JSON.parse).catch(() => ({}));
  return state.session_id === id ? state : {};
}

export type ExternalHerdrOptions = {
  sockets?: () => Promise<string[]>;
  rpc?: (socket: string) => HerdrRpc;
  stop?: typeof nativeClaudeStop;
};
