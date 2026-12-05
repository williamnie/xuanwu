/**
 * v0.4.0 M2.5：技能声明了 runs_on 某个节点时，命令在那台机器上跑（比如控制家里设备的技能要跑在能连到设备的那台）。
 *
 * 只有中心的技能执行（executeSkillRun）会调这个方法：它只发已采纳技能、按声明展开并核对过的命令，
 * 信任边界与中心在节点上跑 coding agent 相同（设备令牌认证的中心）。cwd 原样传来，由节点按自己的 home 展开。
 */
import type { NodeCommandHandler } from "./agent.ts";
import { normalizeHostShellRequest, runHostShellCommand, type HostShellRequest, type HostShellResult } from "../pi/tools/hostShell.ts";

export const NODE_SKILL_COMMAND_METHOD = "skill.command";

export const nodeSkillCommandHandlers: Record<string, NodeCommandHandler> = {
  [NODE_SKILL_COMMAND_METHOD]: async (params) => runHostShellCommand(normalizeHostShellRequest((params ?? {}) as Record<string, unknown>))
};

type RemoteRunner = (nodeId: string, request: HostShellRequest) => Promise<HostShellResult>;
let remoteRunner: RemoteRunner | null = null;

/** 中心进程装上「经节点连接调用」的实现；分进程部署时 Agentic Worker 经 Core 转发。 */
export function installRemoteSkillCommandRunner(runner: RemoteRunner): () => void {
  remoteRunner = runner;
  return () => { if (remoteRunner === runner) remoteRunner = null; };
}

export async function runSkillCommandOnNode(nodeId: string, request: HostShellRequest): Promise<HostShellResult> {
  if (!remoteRunner) throw new Error(`no node connection in this process; cannot run skill commands on ${nodeId}`);
  return await remoteRunner(nodeId, request);
}

export function skillCommandTimeoutMs(request: HostShellRequest): number {
  return Math.max(1, request.timeout_seconds) * 1000 + 10_000;
}
