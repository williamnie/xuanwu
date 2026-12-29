import { effortsFor, type ReplyModel, type ReplySettings } from "../../../backend-ts/src/app/sessionReplySettings.ts";
import type { DirectOptions } from "../../../backend-ts/src/core/packages/remote/direct.ts";
import { currentLanguage } from "../../../backend-ts/src/core/web/i18n.ts";

export const newSessionLabel = () => currentLanguage() === "zh" ? "新建会话" : "New session";

export type StartGroup = { machineKey: string; projectId?: number; project?: string; preferred?: { machine: string; path: string }; unlinked?: boolean };
export type StartSelection = ReplySettings & { target: string; agent: string };

export function withStartModel(choice: StartSelection, model: string | undefined, models: ReplyModel[]): StartSelection {
  const { target, agent, effort, speed } = choice;
  const next: StartSelection = { target, agent, ...(model && { model }) };
  if (agent !== "codex") return next;
  const selected = models.find(row => model ? row.id === model : row.isDefault);
  if (effort && effortsFor(agent, selected).includes(effort)) next.effort = effort;
  if (speed === "standard" || speed === "fast" && selected?.fast !== false) next.speed = speed;
  return next;
}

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
  const machine = options.machines.find(row => row.key === target.machineKey);
  const agents = machine?.agents;
  const picked = agents?.find(row => row.id === (agent ?? target.agent)) ?? (agent ? undefined : agents?.[0]);
  if (!picked) return;
  const model = picked.id === target.agent ? target.model : undefined;
  const defaults = picked.id === "codex" && target.agent === "codex" && machine?.codexSettings
    ? { effort: target.effort, speed: target.speed } : {};
  return withStartModel({ target: id, agent: picked.id, ...defaults }, picked.models.find(row => row.id === model)?.id, picked.models);
}

// 项目旁的加号只认所在电脑的这个项目。若有多份，先用项目设置里指定的目录。
export function startInGroup(options: DirectOptions, group?: StartGroup, previous?: StartSelection) {
  const matches = group ? matchingTargets(options, group) : options.targets;
  const saved = matches.find(row => row.id === previous?.target);
  if (saved && previous) {
    const machine = options.machines.find(row => row.key === saved.machineKey);
    const agent = machine?.agents.find(row => row.id === previous.agent);
    if (agent && (!previous.model || agent.models.some(model => model.id === previous.model))) {
      const choice = machine?.codexSettings ? previous : { target: previous.target, agent: previous.agent };
      return withStartModel(choice, previous.model, agent.models);
    }
  }
  const target = !group || matches.length === 1 ? matches[0] : matches.find(row => row.machine === group.preferred?.machine && row.path === group.preferred.path);
  return target && chooseStart(options, target.id);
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
