import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { settingsProblem } from "../../../backend-ts/src/app/sessionReplySettings.ts";

export type StartGroup = { machineKey: string; projectId?: number; project?: string; unlinked?: boolean };
export type StartSelection = { target: string; agent: string; model?: string };

// 名称相同也不能把一个项目的首句发到另一台电脑，未关联的目录也不混入同名项目。
export function matchingTargets(options: DirectOptions, group: StartGroup) {
  return options.targets.filter(row => {
    if (group.machineKey && row.machineKey !== group.machineKey) return false;
    if (group.projectId !== undefined) return group.projectId === row.projectId;
    if (group.project !== undefined) return row.projectId === undefined && row.project === group.project;
    return !group.unlinked || row.projectId === undefined;
  });
}

export function chooseStart(options: DirectOptions, id: string, agent?: string): StartSelection | undefined {
  const target = options.targets.find(row => row.id === id);
  if (!target) return;
  const agents = options.machines.find(row => row.key === target.machineKey)?.agents;
  const picked = agents?.find(row => row.id === (agent ?? target.agent)) ?? (agent ? undefined : agents?.[0]);
  if (!picked) return;
  const model = picked.id === target.agent ? target.model : undefined;
  return { target: id, agent: picked.id, ...(model && !settingsProblem(picked.id, { model }, picked.models) ? { model } : {}) };
}

// 没收到回执时，保留同一份原文的请求编号。改选目标或成功发出后，下一条才用新编号。
export function directDraft() {
  let last: { body: string; id: string } | undefined;
  return {
    request(choice: StartSelection, text: string) {
      const payload = { op: "createSession", ...choice, text };
      const body = JSON.stringify(payload);
      if (last?.body !== body) last = { body, id: crypto.randomUUID() };
      return { ...payload, requestId: last.id };
    },
    sent() { last = undefined; },
  };
}
