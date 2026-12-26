import { atHour, dayKey } from "../clock.ts";
import type { Core } from "../core.ts";
import type { issuesPackage } from "../packages/issues/issues.ts";
import type { Projects } from "../packages/projects/book.ts";
import { shorten } from "../packages/projects/repos.ts";
import { type entryOf, sourceNames } from "../usage.ts";

// 旧记录只有输入、缓存读、输出和次数。input 已含缓存写，金额和来源都不能补猜。
type Entry = Partial<ReturnType<typeof entryOf>>;
function totals() {
  return { tokens: 0, input: 0, cached: 0, unsplit: 0, cacheRate: null as number | null,
    usd: null as number | null, estimated: 0, unpriced: 0 };
}
export type Totals = ReturnType<typeof totals>;
function count(sum: Totals, one: Entry, amount: number) {
  sum.tokens += amount;
  sum.unsplit += one.unsplit ?? 0;
  sum.input += (one.input ?? 0) + (one.cached ?? 0) + (one.cacheWrite ?? 0);
  sum.cached += one.cached ?? 0;
  sum.cacheRate = sum.input ? sum.cached / sum.input : null;
  if (one.usd == null) sum.unpriced++;
  else {
    sum.usd = (sum.usd ?? 0) + one.usd;
    if (one.estimated) sum.estimated++;
  }
}
function group(groups: Map<string, Totals>, name: string) {
  if (!groups.has(name)) groups.set(name, totals());
  return groups.get(name)!;
}
const byCost = (a: Totals, b: Totals) => (b.usd ?? -1) - (a.usd ?? -1) || b.tokens - a.tokens;
const ranked = (groups: Map<string, Totals>) => Array.from(groups, ([name, sum]) => ({ name, ...sum })).sort(byCost);

// 直接派的代码活也有进入目录的流水。开工可能早于所选日期，只取这段用量涉及的活。
function jobProjects(core: Core, jobs: Set<string>, projects: Projects | undefined, home: (machine: string) => string | undefined) {
  const places = new Map<string, string>();
  if (!jobs.size) return places;
  const rows = core.store.all(`select text from journal where kind='file' and status='code'
    and json_extract(text, '$.job') in (select value from json_each(?)) order by id`, JSON.stringify([...jobs]));
  for (const { text } of rows) {
    const { job, machine = "本机", path } = JSON.parse(text);
    if (typeof path !== "string") continue;
    const base = home(machine), dir = base ? shorten(path, base) : path;
    places.set(job, projects?.at(machine, dir)?.name ?? (machine === "本机" ? dir : `${dir}（${machine}）`));
  }
  return places;
}

function report(core: Core, length: number, projects: Projects | undefined, home: (machine: string) => string | undefined) {
  const now = core.clock.now(), start = atHour(now, 0, 1 - length);
  const days = Array.from({ length }, (_, i) => ({
    day: dayKey(atHour(start, 0, i)), ...totals(), main: totals(), code: totals(), other: totals(),
  }));
  const dates = new Map(days.map(day => [day.day, day]));
  const total = totals(), sources = new Map<string, Totals>(), models = new Map<string, Totals>();
  const byProject = new Map<string, Totals>(), jobs = new Set<string>();
  const board = core.packages.find(p => p.id === "issues") as ReturnType<typeof issuesPackage> | undefined;
  const issues = new Map<number, Totals & { id: number; title?: string; project?: string }>();
  const entries = core.store.all("select at, amount, text from journal where kind='usage' and at>=? and at<=?", start, now)
    .map(({ at, amount, text }) => {
      const one: Entry = JSON.parse(text);
      if (one.source === "code" && one.job && !one.issueId) jobs.add(one.job);
      return { at, amount, one };
    });
  const places = jobProjects(core, jobs, projects, home);
  for (const { at, amount, one } of entries) {
    const day = dates.get(dayKey(at))!;
    const source = one.source ?? "legacy";
    const model = one.model ? [one.provider, one.model].filter(Boolean).join(" · ") : "模型未知";
    let project = one.job && places.get(one.job);
    if (one.issueId) {
      const id = one.issueId;
      if (!issues.has(id)) issues.set(id, { id, ...board?.forUsage(id), ...totals() });
      const issue = issues.get(id)!;
      project = issue.project;
      count(issue, one, amount);
    }
    for (const sum of [total, day, source === "main" ? day.main : source === "code" ? day.code : day.other,
      group(sources, sourceNames[source]), group(models, model), group(byProject, project || "未关联项目")]) {
      count(sum, one, amount);
    }
  }
  return {
    total, days, sources: ranked(sources), models: ranked(models), projects: ranked(byProject),
    issues: [...issues.values()].filter(one => one.usd !== null).sort(byCost).slice(0, 10),
  };
}
export type UsageReport = ReturnType<typeof report>;

export function usageOf(core: Core, params: URLSearchParams, projects: Projects | undefined, home: (machine: string) => string | undefined): Response {
  const days = params.get("days") ?? "7";
  if (!["1", "7", "30"].includes(days)) return Response.json({ error: "只能看今天、7 天或 30 天" }, { status: 400 });
  return Response.json(report(core, Number(days), projects, home), { headers: { "cache-control": "no-store" } });
}
