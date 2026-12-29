import { Type, type Static } from "@sinclair/typebox";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { isContinuationUpdate } from "../../../app/sessionContinuationTypes.ts";
import { modelId, settingsProblem, type ReplyModel } from "../../../app/sessionReplySettings.ts";
import { Refused } from "../../turn.ts";
import type { Project } from "../projects/book.ts";
import { directAgentIds as agents, type DirectAgent, type DirectResult } from "./directNode.ts";
import type { Heard } from "./ear.ts";
import type { Site } from "./remote.ts";

export const WorkspaceStart = Type.Object({
  op: Type.Literal("createSession"),
  requestId: Type.String({ pattern: "^[a-zA-Z0-9_-]{8,100}$" }),
  target: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  agent: Type.Union(agents.map(id => Type.Literal(id))),
  model: Type.Optional(Type.String({ pattern: modelId.source })),
  text: Type.String({ minLength: 1, maxLength: 4000 }),
}, { additionalProperties: false });

type Start = Static<typeof WorkspaceStart>;
interface Target {
  id: string; machineKey: string; machine: string; projectId?: number; project: string; path: string;
  agent?: string; model?: string;
}
export interface DirectOptions { targets: Target[]; machines: Array<{ key: string; agents: DirectAgent[] }> }
export interface Locations {
  sites(): Site[];
  projects?(): Project[];
  project?(machine: string, cwd: string): number | undefined;
  home?(machine: string): string | undefined;
}
type Found = { site: string; deviceId?: string; heard: Heard };
type Admission = { messageId: string; recover: boolean };
export type StartSession = (body: Start, actor: string, claim: () => Admission) => Promise<string>;

function checkedModels(models: ReplyModel[]) {
  return models.filter(one => typeof one?.id === "string" && modelId.test(one.id)).slice(0, 100);
}
async function available(site: Site): Promise<DirectAgent[]> {
  const got = await site.ask({ do: "directAgents" }, 5000).catch(() => null);
  if (!got || typeof got !== "object" || !("agents" in got) || !Array.isArray(got.agents)) return [];
  return got.agents.flatMap(one => agents.includes(one?.id) && Array.isArray(one.models)
    ? [{ id: one.id, models: checkedModels(one.models) }] : []);
}

// “~”只指向所选电脑的主目录，不能在断线重连后换成另一个用户的同名目录。
function resolveTarget(o: Locations, site: Site, path: string) {
  if (!path.startsWith("~/")) return path;
  const home = o.home?.(site.name);
  return home && home + path.slice(1);
}

// 选择绑定设备和确切目录。提交时只认重新查到的目标，不接受页面给出的路径。
function targets(o: Locations, seen: Found[]): Target[] {
  const sites = o.sites(), rows = new Map<string, Target>();
  function add(site: Site, path: string, project: string, row?: Project) {
    if (!site.id || !path || path === "/" || !/^(?:~)?\//.test(path)) return;
    const folder = resolveTarget(o, site, path);
    if (!folder) return;
    const id = createHash("sha256").update(JSON.stringify([site.id, site.name, row?.id, folder])).digest("hex");
    const agent = row?.agent === "agy" ? "antigravity" : row?.agent;
    rows.set(id, { id, machineKey: site.id, machine: site.name, projectId: row?.id, project, path,
      ...(agent && { agent, ...(row?.model && { model: row.model }) }) });
  }
  for (const row of o.projects?.() ?? []) {
    if (row.hidden) continue;
    for (const place of row.places) {
      const site = sites.find(one => one.name === place.machine);
      if (site) add(site, place.path, row.name, row);
    }
  }
  // 没登记过的项目，只能选本台电脑刚刚报过的本人会话目录。已隐藏的项目也有编号。
  for (const { deviceId, site: name, heard } of seen) {
    const site = sites.find(one => one.id && one.id === deviceId && one.name === name);
    if (site && !o.project?.(name, heard.cwd)) add(site, heard.cwd, heard.project);
  }
  return [...rows.values()];
}

export function directChats(o: Locations, refresh: () => Promise<void>, seen: () => Found[],
  record: (site: Site, result: DirectResult, body: Start, actor: string) => string) {
  async function options(): Promise<DirectOptions> {
    const [machines] = await Promise.all([
      Promise.all(o.sites().filter(one => !!one.id).map(async site => ({ key: site.id!, agents: await available(site) }))),
      refresh(),
    ]);
    return { targets: targets(o, seen()), machines };
  }

  const changed = "电脑或项目目录已变，请重新选择";
  const unknown = "还没确认是否创建成功，请先查看会话列表，重试会核对同一次请求";
  const pending = new Map<string, Promise<string>>();
  const createSession: StartSession = async (body, actor, claim) => {
    const { target, agent, model, text } = body;
    // 已登记项目直接查项目簿，发首句不必等其他电脑轮询完所有历史会话。
    const known = () => targets(o, []).find(one => one.id === target);
    const registered = known();
    if (!registered) await refresh();
    const match = registered ? known : () => targets(o, seen()).find(one => one.id === target);
    const selected = registered ?? match();
    const site = selected && o.sites().find(one => one.id === selected.machineKey && one.name === selected.machine);
    if (!selected || !site) throw new Refused(changed);
    const coder = (await available(site)).find(one => one.id === agent);
    if (!coder) throw new Refused("所选电脑上没有这个执行助手，请换一个");
    const why = model && settingsProblem(agent, { model }, coder.models);
    if (why) throw new Refused(why);
    const folder = resolveTarget(o, site, selected.path);
    if (!folder || !match()) throw new Refused(changed);
    const { messageId, recover } = claim();
    const active = pending.get(messageId);
    if (active) return active;
    async function launch(machine: Site, folder: string) {
      const read = () => machine.ask({ do: "directResult", message_id: messageId }, 8000).catch(() => null);
      // 首发之前已持久化编号。掉线或重启后只查原机的记录，避免同一句开两份。
      const result = recover ? await read() : await machine.ask({ do: "directStart",
        input: { message_id: messageId, folder, agent, text, ...(model && { model }) } }, 60_000).catch(read);
      if (!result || typeof result !== "object" || !("heard" in result)) {
        const status = await machine.ask({ do: "status", message_id: messageId }, 5000).catch(() => null);
        if (isContinuationUpdate(status) && status.message_id === messageId && status.status === "failed")
          throw new Refused("没能启动会话，请检查所选电脑上的 Agent 和项目目录");
        throw new Refused(unknown);
      }
      const { update, heard } = result;
      if (!isContinuationUpdate(update) || update.message_id !== messageId || !heard || heard.agent !== agent ||
          !/^[0-9a-f-]{36}$/i.test(heard.id) || heard.cwd !== folder || !isAbsolute(heard.cwd) ||
          !Number.isSafeInteger(heard.promptAt) || !Number.isSafeInteger(heard.stopAt) ||
          ![heard.title, heard.project, heard.host, heard.branch, heard.said].every(value => typeof value === "string")) throw new Refused(unknown);
      return record(machine, result, body, actor);
    }
    const run = launch(site, folder);
    pending.set(messageId, run);
    try { return await run; } finally { pending.delete(messageId); }
  };
  return { options, createSession };
}
