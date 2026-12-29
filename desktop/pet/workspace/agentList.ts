import { machineName } from "../../../backend-ts/src/core/web/i18n.ts";
import { ui } from "./ui.ts";
import type { AppAgentSessionSummary as Session } from "../../../backend-ts/src/app/appSessionContract.ts";

const agents: Record<string, { name: string; icon: string }> = {
  codex: { name: "Codex", icon: "square-terminal" },
  claude: { name: "Claude", icon: "asterisk" },
  "pi-coding-agent": { name: "Pi", icon: "pi" },
  antigravity: { name: "Antigravity", icon: "orbit" },
};
// 旧会话也会用简写 pi。
const agentInfo = (agent: string) => agents[agent === "pi" ? "pi-coding-agent" : agent];
export const agentName = (agent: string) => agentInfo(agent)?.name ?? agent;
export const agentIcon = (agent: string) => agentInfo(agent)?.icon ?? "square-terminal";

type Source = "local" | "remote" | "unknown";
export const sourceOf = (s: Session): Source => (!s.machine_key ? "unknown" : s.machine_key === "local" ? "local" : "remote");
export const machineOf = (s: Session) => s.machine_key ?? "host:" + s.machine;
export const groupKey = (s: Session) => JSON.stringify([s.project_id ?? s.project, machineOf(s)]);
export const targetOf = (s: Pick<Session, "subject_key" | "id">) => s.subject_key ?? s.id;

export function shortAge(iso: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000);
  if (minutes < 1) return ui("刚刚", "Just now");
  if (minutes < 60) return minutes + "m";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h";
  if (minutes < 10080) return Math.floor(minutes / 1440) + "d";
  return Math.floor(minutes / 10080) + "w";
}

export function machineOptions(rows: Session[]) {
  const machines = new Map(rows.map((s) => [machineOf(s), s.machine]));
  const labels = [...machines.values()];
  for (const [id, name] of machines) {
    if (labels.indexOf(name) !== labels.lastIndexOf(name)) machines.set(id, name + " · " + id.slice(-8));
  }
  return machines;
}

export function matchesSession(s: Pick<Session, "title" | "summary" | "project" | "machine" | "agent">, words: string) {
  return [s.title || s.summary || "", s.project, s.machine, machineName(s.machine), agentName(s.agent)]
    .some(value => value.toLowerCase().includes(words));
}

// 中枢按最近活动倒序返回，项目顺序由各组最新一条决定。
export function groupsFor(rows: Session[], project: string, machine: string, query: string) {
  const groups = new Map<string, { key: string; name: string; source: Source; machine: string; rows: Session[] }>();
  const words = query.trim().toLowerCase();
  for (const s of rows) {
    if (project && project !== String(s.project_id ?? "other")) continue;
    if (machine && machine !== machineOf(s)) continue;
    if (words && !matchesSession(s, words)) continue;
    const key = groupKey(s);
    if (!groups.has(key))
      groups.set(key, { key, name: s.project || ui("未关联项目", "No project"), source: sourceOf(s), machine: machineOf(s), rows: [] });
    groups.get(key)!.rows.push(s);
  }
  return [...groups.values()];
}
