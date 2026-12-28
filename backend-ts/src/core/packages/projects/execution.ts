import { Refused } from "../../turn.ts";
import { ONLY_CODEX, speedOf, speedy } from "../code.ts";
import type { Settings } from "./book.ts";

export interface ProjectAgent { id: string; name: string; models?: boolean; machines?: string[] }

/** 只把各电脑实际报告过的助手列入项目选项。离线时保留上一次的名单。 */
export function projectAgents(machines: string[], read: (machine: string) => ProjectAgent[] | undefined) {
  const entries = new Map<string, ProjectAgent>();
  for (const machine of machines) for (const { id, name, models } of read(machine) ?? []) {
    const entry = entries.get(id);
    if (entry) entry.machines!.push(machine);
    else entries.set(id, { id, name, models, machines: [machine] });
  }
  return [...entries.values()];
}

export function checkExecution(change: Settings, agents: ProjectAgent[], current?: string | null, location?: string) {
  if (typeof change.agent === "string") {
    const word = change.agent.replace(/^@/, "").split("@")[0].toLowerCase();
    const hit = agents.find(row => [row.id, row.name.toLowerCase()].includes(word));
    if (!hit) throw new Refused(`没有 ${change.agent} 这个 AI，有：${agents.map(row => row.name).join("、") || "一个都没装"}`);
    change.agent = hit.id;
  }
  const agent = change.agent === undefined ? current : change.agent;
  const info = agents.find(one => one.id === agent);
  if (location && info?.machines && !info.machines.includes(location)) throw new Refused("所选电脑上没有这个执行助手，请换一个");
  if ((change.model || change.effort) && !agent) throw new Refused("模型是跟着 AI 走的，要先定用谁（agent）");
  if ((change.model || change.effort) && info?.models === false) throw new Refused(`${info.name} 用什么模型要在它自己那里定，这里管不了`);
  if (change.speed) {
    if (!agent) throw new Refused("速度是跟着 AI 走的，要先定用谁（agent）");
    speedOf(change.speed);
    if (!speedy(agent)) throw new Refused(ONLY_CODEX);
  }
}

/** 只接受新项目表单中的选项。目录来自执行端核实的结果，不接受第二份路径。 */
export function initialSettings(value: unknown, agents: ProjectAgent[], machine: string): Settings & { makeDefault?: boolean } {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Refused("内容没写对");
  const defaults: Settings & { makeDefault?: boolean } = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key === "makeDefault" && typeof raw === "boolean") {
      if (raw) defaults.makeDefault = true;
      continue;
    }
    if (!["agent", "model", "effort", "speed", "about", "aliases"].includes(key) || typeof raw !== "string" || raw.length > 2000) throw new Refused("内容没写对");
    const text = raw.trim();
    if (!text) continue;
    if (key === "effort" && !["low", "medium", "high", "xhigh", "max"].includes(text)) throw new Refused("思考深度没选对");
    if (key === "model" && (text.length > 100 || /[\r\n]/.test(text))) throw new Refused("模型名称请写一行，最多 100 个字");
    Object.assign(defaults, { [key]: text });
  }
  checkExecution(defaults, agents, undefined, machine);
  return defaults;
}
