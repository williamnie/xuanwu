import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { type Bench, bench } from "../../exam/bench.ts";
import type { Who } from "../../inbox.ts";
import type { Brain } from "../../model.ts";
import type { Package, Worker } from "../../package.ts";
import { buildTools } from "../../tools.ts";
import { Projects } from "../projects/book.ts";
import { type Board, type Issue, issuesPackage } from "./issues.ts";

type Job = Parameters<Worker["start"]>[0];
interface Lab { brain?: () => Brain; dir?: string; /** 开工时报的错。 */ broken?: () => Error | undefined; /** 主人自己正在哪些项目里干活。 */ own?: Record<string, string>; coder?: false | Package; /** 一台电脑上同时最多几个。 */ most?: Record<string, number>; /** 有没有接项目插件。 */ projects?: boolean }
export async function issueFixture(dirs: string[], o: Lab = {}) {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), "xuanwu-issues-"));
  if (!o.dir) dirs.push(dir);
  const jobs = new Map<string, Job>(), stopped: string[] = [], own = o.own ?? {};
  const code: Package = { id: "code", actions: [], workers: [{
    name: "code", level: "change", levelOf: args => args.then ? "irreversible" : "change", description: "写代码", params: Type.Object({ project: Type.String() }),
    start: job => { const error = o.broken?.(); if (error) throw error; jobs.set(job.id, job); job.progress("开工了"); return { stop: () => { stopped.push(job.id); return Promise.resolve(0); } }; },
    resume: job => { jobs.set(job.id, job); return { stop: () => { stopped.push(job.id); return Promise.resolve(0); } }; },
  }] };
  let book: Projects | undefined;
  const most = o.most ?? {}, plugged = { projects: true };
  const mine = await bench(clock => {
    book = o.projects ? new Projects(dir, { now: () => clock.now(), here: "本机", reserved: () => [] }) : undefined;
    return { packages: [...(o.coder === false ? [] : [o.coder ?? code]), issuesPackage({ dir, brain: o.brain, now: () => clock.now(), home: () => "/home/me", projects: () => plugged.projects ? book : undefined, most: machine => most[machine] ?? 2, own: (_machine, project) => own[project] ? { id: own[project], who: "Codex", title: "在改排序" } : undefined })] };
  });
  const seen = (machine: string, ...names: string[]) => book!.report(machine, "/home/me", names.map(name => ({ path: `/home/me/${name}`, remote: `github.com/me/${name}`, usedAt: 1 })), []);
  const pack = () => mine.core.packages.find(one => one.id === "issues")!;
  const outside = async (body: object, from = "linux") => await pack().outside!(body as never, from) as { text: string; issues?: Issue[] };
  const use = async (name: string, args: object) => ((await buildTools(mine.core).find(tool => tool.name === name)!.execute("", args as never, undefined, undefined, undefined as never)).content[0] as { text: string }).text;
  const board = () => pack().page!.view() as Board;
  const at = (id: number) => board().issues.find(one => one.id === id)?.status;
  const why = (id: number) => board().issues.find(one => one.id === id)?.note ?? "";
  const drag = async (ids: number[], to: string) => { await pack().page!.press({ act: "move", issues: ids, to }); await mine.settle(); };
  /** 外面的 Codex 建几个。 */
  const plan = (...list: Array<Record<string, unknown>>) => outside({ act: "create", by: "Codex", session: "codex-1", issues: list.map((one, i) => ({ key: `k${i + 1}`, project: "/home/me/项目甲", title: `第 ${i + 1} 件`, body: "改对\n## 验收标准\n- 测试过", ...one })) });
  const say = async (from: Who, more: Parameters<Bench["turn"]>[2] = {}) => { await mine.turn(from, "办这件", more); };
  const finish = async (job: string, ok = true, text = "改好了，测试过了") => { jobs.get(job)!.finish(ok, text); await mine.settle(); };
  return { bench: mine, dir, jobs, stopped, own, most, plugged, book: book!, seen, pack, outside, use, board, at, why, drag, plan, say, finish };
}
