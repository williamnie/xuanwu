import type { Core } from "../../core.ts";
import type { issuesPackage } from "../issues/issues.ts";
import { shorten } from "../projects/repos.ts";
import type { Projects } from "../projects/book.ts";

export interface Fact { at: number; key: string; project: string; source: string; request: string; result: string }
export type Desk = Pick<Core, "store" | "packages">;

export function projectOf(projects: Projects | undefined, machine: string, path: string): string {
  return projects?.at(machine, path)?.name ?? (path || "玄武");
}

/** 按验收、办完、收到成功回执的时间记。开工回执和看板上的流转都不算成果。 */
export function facts({ store, packages }: Desk, projects: Projects | undefined, from: number, to: number, home?: (machine: string) => string | undefined): Fact[] {
  const board = packages.find(pack => pack.id === "issues") as ReturnType<typeof issuesPackage> | undefined;
  const items: Fact[] = [];
  function projectOfArgs(raw: string | null) {
    const args = JSON.parse(raw ?? "{}");
    return typeof args.project === "string" ? projectOf(projects, args.machine ?? "本机", args.project) : "玄武";
  }
  for (const one of board?.finished(from, to) ?? []) {
    items.push({ at: one.updated, key: `issue:${one.id}`, project: one.project, source: `Issue #${one.id}`, request: one.title, result: one.note || one.result || "已验收" });
  }
  for (const row of store.all("select id,title,known,updated_at from todos where state='done' and updated_at>=? and updated_at<?", from, to)) {
    items.push({ at: row.updated_at, key: `todo:${row.id}`, project: "玄武", source: "待办", request: row.title, result: row.known || "已办完" });
  }
  // 看板派的活还要验，不能因为代码 AI 退出了就记为做完。有待办的也只记最后的待办。
  const jobs = store.all(`select id,kind,task,result,started_at,ended_at,
      (select g.args from journal j join grants g on g.id=j.action
       where j.kind='receipt' and j.status='done' and j.text like 'J'||jobs.id||' %' and g.action='job_'||jobs.kind limit 1) args
      from jobs where state='done' and todo is null and ended_at>=? and ended_at<?`, from, to);
  // 只读活直接派，没有授权回执。入口流水由执行机记下实际目录，中枢补上机器名和活号。
  const places = new Map<string, string>();
  const lookups = jobs.filter(row => row.kind === "code_look");
  if (lookups.length) {
    const wanted = new Set(lookups.map(row => `J${row.id}`));
    const since = Math.min(...lookups.map(row => row.started_at));
    for (const { text } of store.all("select text from journal where kind='file' and status='code' and at>=? and at<? order by id", since, to)) {
      const { job, path, machine = "本机" } = JSON.parse(text);
      if (!wanted.has(job) || typeof path !== "string") continue;
      const base = home?.(machine);
      places.set(job, projectOf(projects, machine, base ? shorten(path, base) : path));
    }
  }
  for (const row of jobs) {
    if (/^Issue #\d+\b/.test(row.task)) continue;
    items.push({ at: row.ended_at, key: `job:${row.id}`, project: places.get(`J${row.id}`) ?? projectOfArgs(row.args), source: "派活", request: row.task, result: row.result.split("\n\n【程序看到的】")[0] });
  }
  for (const row of store.all(`select g.id,g.action,g.args,j.at,j.text from journal j join grants g on g.id=j.action
      where j.kind='receipt' and j.status='done' and g.todo is null and j.at>=? and j.at<?`, from, to)) {
    if (/^job_|issue/.test(row.action) || row.text.includes("转到后台接着跑")) continue;
    const project = projectOfArgs(row.args);
    items.push({ at: row.at, key: `action:${row.id}`, project, source: "玄武", request: row.action, result: row.text || "已办完" });
  }
  return items;
}
