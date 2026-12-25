import { type ChildProcess, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Type } from "typebox";
import type { Used } from "../model.ts";
import type { Package, Worker } from "../package.ts";
import { Refused } from "../turn.ts";
import { countIn, endOwn, startOwn } from "./box.ts";
import { FileDoor, type FileRules } from "./files.ts";

/** 一行输出里看得出来的事。problem 是空串表示之前的毛病好了。 */
export interface Step { said?: string; command?: string; ran?: { command: string; code: number | null }; thread?: string; problem?: string; used?: Used }
type Mode = "change" | "look";
/** 干活的那个 AI，主人电脑上装着的。交代单从标准输入给它。 */
export interface Coder {
  id: string; name: string;
  /** thread 是上一次的那段对话，有就接着聊。 */
  argv(job: { mode: Mode; thread?: string }): string[];
  read(line: string): Step;
}
export interface CodeOptions {
  /** 记每个活的地方。 */
  dir: string; home: string; rules(): FileRules;
  /** 每次派活时现问，排在前面的先用。 */
  coders(): Coder[];
  onUsage?(used: Used): void;
}

const MINUTES = { change: 120, look: 30 };
const MOST = 2;
const MAX_LOG = 20_000_000;
const SHOW = 12_000;
const PROMPT = {
  change: `玄武替主人派给你一件活，就在你现在这个目录里做。主人不在旁边，有拿不准的自己定，最后说出来。

只做交代单上的事，照仓库里的说明和现有写法来。目录里可能有主人自己没提交的改动，不是你改的别还原、别一起提交。交代单没说提交就不提交；推送、发布、部署都不做，要做的写在最后。改完跑相关的测试。

最后用几句话写清楚：改了什么；怎么确认的，跑了什么、结果怎样；没做成的、拿不准的。没跑过就写没跑过。`,
  look: `玄武替主人派你查一个问题，就在你现在这个目录里。只查不改，什么都别写。

最后写清楚：结论；依据，写到哪个文件第几行，或者跑了什么、结果怎样；拿不准的。`,
};

/** 一个活的底账。 */
interface Sheet { id: string; mode: Mode; agent: string; project: string; task: string; base?: string; /** 开工时主人还没提交的，路径对着当时的样子。 */ loose: Record<string, string>; files?: string[]; thread?: string; result?: string; /** 还在跑的那组进程。 */ unit?: string }

/** 只看不写主人的仓库，也不跑仓库里设的外部程序。 */
function git(cwd: string, ...args: string[]): { ok: boolean; out: string } {
  const run = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 50_000_000 });
  return { ok: run.status === 0, out: (run.stdout ?? "").trimEnd() };
}
/** 没提交的文件，和它们现在的样子。 */
function looseIn(top: string): Record<string, string> {
  const paths = git(top, "status", "--porcelain", "-z", "-uall", "--no-renames").out.split("\0").filter(Boolean).map(line => line.slice(3));
  return Object.fromEntries(paths.map(path => { const at = statSync(join(top, path), { throwIfNoEntry: false }); return [path, at ? `${at.mtimeMs}/${at.size}` : "没了"]; }));
}
/** 主人自己的环境原样给它；玄武的密钥不给，外层如果也是 Claude Code 开的，它那些记号去掉。记上是玄武派的，hook 就不当成主人自己的会话。 */
const environment = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(XUANWU_|CLAUDECODE$|CLAUDE_(PID|EFFORT)$|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|MESSAGING_|CHILD_|SESSION_|STARTER_|PERSONS_))/.test(key))), XUANWU_MANAGED_EXECUTION: "1" });

/** 给主人电脑上的 Codex、Claude 派活。就在主人的项目目录里干，跟他自己开一个没有两样。 */
export function codePackage(options: CodeOptions): Package {
  const { dir, home } = options;
  if (!options.coders().length) return { id: "code", actions: [] };
  mkdirSync(dir, { recursive: true });
  const door = new FileDoor({ home, work: dir, backup: dir, rules: options.rules });
  /** 正在跑的：活的编号对着项目。 */
  const busy = new Map<string, Sheet>();
  const save = (sheet: Sheet) => writeFileSync(join(dir, `${sheet.id}.json`), JSON.stringify(sheet, null, 1));
  const find = (job: string): Sheet => {
    const file = join(dir, `${job.trim().toUpperCase()}.json`);
    if (!/^J\d+$/i.test(job.trim()) || !existsSync(file)) throw new Refused(`没有 ${job} 这个代码活`);
    return JSON.parse(readFileSync(file, "utf8")) as Sheet;
  };
  // 上回没来得及收拾就断了的，别让它在主人目录里没人管地接着改。
  for (const name of readdirSync(dir)) if (/^J\d+\.json$/.test(name)) { const sheet = find(name.slice(0, -5)); if (sheet.unit) { void endOwn(sheet.unit); save({ ...sheet, unit: undefined }); } }

  /** 这个活动过哪些文件。跑的时候也能问。主人要是同时在改，会混在里面。 */
  function touched(sheet: Sheet): { files: string[]; loose: Record<string, string>; commits: string } | undefined {
    if (!sheet.base) return undefined;
    const loose = looseIn(sheet.project);
    const commits = git(sheet.project, "log", "--format=  %h %s", "-30", `${sheet.base}..HEAD`).out;
    const committed = commits ? git(sheet.project, "diff", "--name-only", "--no-renames", "-z", sheet.base, "HEAD").out.split("\0").filter(Boolean) : [];
    return { loose, commits, files: [...new Set([...committed, ...Object.keys({ ...loose, ...sheet.loose }).filter(path => loose[path] !== sheet.loose[path])])].sort() };
  }
  function summary(sheet: Sheet, still: number): string {
    const tail = still ? `它留了 ${still} 个进程还在后台跑。` : "";
    const seen = touched(sheet);
    if (!seen) return `【程序看到的】${door.short(sheet.project)} 不是 git 仓库，动了哪些文件只能听它自己说。${tail}`;
    sheet.files = seen.files;
    const own = Object.keys(sheet.loose).length;
    const before = own ? `主人原来就有 ${own} 个文件没提交。` : "";
    if (!seen.files.length) return `【程序看到的】${door.short(sheet.project)} 里没有文件变化。${before}${tail}`;
    const rows = seen.files.slice(0, 40).map(path => `  ${path}${path in sheet.loose ? "（主人原来就在改）" : path in seen.loose ? "（没提交）" : ""}`);
    return [`【程序看到的】${door.short(sheet.project)} 的 ${git(sheet.project, "branch", "--show-current").out || "HEAD"} 上，动了 ${seen.files.length} 个文件：`, ...rows, ...(seen.files.length > 40 ? ["  后面的没列"] : []),
      ...(seen.commits ? ["提交了：", seen.commits] : []), `${before}${tail}具体改了什么用 look_code 看；漏了的用 job_code 写上 continue ${sheet.id} 接着改。`].join("\n");
  }

  const start = (mode: Mode): Worker["start"] => ({ id, task, args = {}, progress, finish, log }) => {
    const last = args.continue ? find(String(args.continue)) : undefined;
    const all = options.coders();
    const want = args.agent ? String(args.agent) : last?.agent;
    const coder = want ? all.find(one => one.id === want) : all[0];
    if (!coder) throw new Refused(`这台电脑上没装 ${{ codex: "Codex", claude: "Claude" }[want ?? ""] ?? want ?? "Codex 或 Claude"}`);
    if (busy.size >= MOST) throw new Refused("已经有两个代码活在跑了，等一个做完再派");
    let project: string;
    try { project = door.enter(String(args.project ?? last?.project ?? ""), "code", log); } catch (error) { throw new Refused(error instanceof Error ? error.message : String(error)); }
    if ((!args.project && !last) || !statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw new Refused(`没有 ${args.project ? door.short(project) : "写哪个项目"}${args.project ? " 这个目录" : ""}`);
    // 在仓库的哪一层派都行，算账按整个仓库。
    const cwd = project;
    const top = git(project, "rev-parse", "--show-toplevel");
    if (top.ok) project = top.out;
    const other = [...busy.values()].find(one => one.project === project && one.mode === "change");
    if (mode === "change" && other) throw new Refused(`${other.id} 正在 ${door.short(project)} 里改，两个一起改会打架。等它做完，或者先叫停`);

    const base = top.ok ? git(project, "rev-parse", "-q", "--verify", "HEAD").out || undefined : undefined;
    const same = last?.agent === coder.id && last.mode === mode ? last.thread : undefined;
    const unit = `xuanwu-${id.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`;
    const sheet: Sheet = { id, mode, agent: coder.id, project, task, base, loose: base ? looseIn(project) : {}, thread: same, unit };
    save(sheet);
    busy.set(id, sheet);
    const before = last && !same ? `\n\n这件事之前由 ${all.find(one => one.id === last.agent)?.name ?? last.agent} 做过，改动还在目录里。\n当时的交代：\n${last.task}\n它的结果：\n${last.result ?? "没做完就断了"}` : "";
    let said = "", problem = "", kept = 0, stopped = false, left = 0;
    const listen = (line: string) => {
      if (kept < MAX_LOG) { kept += line.length; appendFileSync(join(dir, `${id}.log`), `${line}\n`); }
      const step = coder.read(line);
      if (step.thread && step.thread !== sheet.thread) { sheet.thread = step.thread; save(sheet); }
      if (step.problem !== undefined) problem = step.problem;
      if (step.used) options.onUsage?.(step.used);
      if (step.said) { said = step.said; progress(`${coder.name}：${step.said.split("\n")[0].slice(0, 100)}`); }
      if (step.command) { log?.("command", "start", { command: step.command.slice(0, 2000) }); progress(`${coder.name} 在跑：${step.command.slice(0, 100)}`); }
      if (step.ran) log?.("command", "end", { command: step.ran.command.slice(0, 200), code: step.ran.code });
    };
    const child: ChildProcess = startOwn(unit, cwd, coder.argv({ mode, thread: same }), environment());
    const closed = new Promise<void>(yes => child.on("close", () => yes()));
    child.stdin!.on("error", () => undefined);
    child.stdin!.end(`${PROMPT[mode]}${before}\n\n交代单：\n${task}\n`);
    for (const stream of [child.stdout!, child.stderr!]) createInterface({ input: stream }).on("line", listen);
    progress(`${coder.name} 开工了`);
    const timer = setTimeout(() => { problem = `跑了 ${MINUTES[mode]} 分钟还没完，停掉了`; void endOwn(unit, child.pid); }, MINUTES[mode] * 60_000);
    const doing = (async () => {
      const code = await new Promise<number | null>((yes, no) => { child.on("error", no); child.on("exit", yes); });
      // 它留在后台的程序可能还占着输出，不等那些。
      await Promise.race([closed, Bun.sleep(1000)]);
      if (!problem && !said) problem = `${coder.name} 什么都没说就退出了，退出码 ${code ?? "没有"}`;
      left = countIn(unit);
    })().catch(error => { problem = error instanceof Error ? error.message : String(error); }).then(() => {
      clearTimeout(timer);
      const answer = [problem, said.slice(0, 4000)].filter(Boolean).join("\n");
      sheet.result = stopped ? "叫停了，没做完" : answer;
      const text = mode === "look" ? answer : `${coder.name} 说：\n${answer}\n\n${summary(sheet, left)}`;
      save({ ...sheet, unit: undefined });
      busy.delete(id);
      if (!stopped) finish(!problem, text);
    });
    return { async stop() {
      stopped = true;
      const ending = endOwn(unit, child.pid);
      busy.delete(id);
      const still = await ending;
      await Promise.race([doing, Bun.sleep(5000)]);
      return still;
    } };
  };

  const Project = Type.Optional(Type.String({ description: "主人的哪个项目，写目录，例如 ~/代码/网站。不知道在哪就先用 look_sessions 或者找文件。写了 continue 可以不写", maxLength: 1000 }));
  const Agent = Type.Optional(Type.String({ description: "codex 或 claude。主人点了名才写，没点名就不写" }));
  const who = (args: Record<string, any>) => ({ codex: "Codex", claude: "Claude" } as Record<string, string>)[args.agent] ?? "代码 agent";
  const where = (args: Record<string, any>) => `${args.project ?? ""}${args.continue ? `（接着 ${args.continue}）` : ""}`;
  return {
    id: "code",
    workers: [
      { name: "code", level: "change", start: start("change"), params: Type.Object({ project: Project, agent: Agent, continue: Type.Optional(Type.String({ description: "接着哪个 job_code 改，例如 J3。同一个 AI 会记得之前的；换一个 AI 接手也写上，程序把之前的交代和结果给它" })) }),
        preview: args => `派 ${who(args)} 改 ${where(args)}：${args.task}`,
        description: "派主人电脑上的 Codex 或 Claude 去做一个项目里的事：修毛病、加功能、补测试。就在主人的项目目录里改，跟他自己开一个一样。它看不到你的对话，要做什么、做到什么算完、主人说没说要提交，都写进交代单。要几分钟到一两个小时，你盯着，结果另外来信；回来以后用 look_code 对一对主人要的，漏了就接着派，再告诉主人。主人自己的会话正在那个项目里干活时，先跟他说一声，免得撞上。" },
      { name: "code_look", level: "look", start: start("look"), params: Type.Object({ project: Project, agent: Agent }), preview: args => `派 ${who(args)} 看 ${where(args)}：${args.task}`,
        description: "派 Codex 或 Claude 去查主人的一个项目，只查不改：为什么出错、某处怎么实现的。别人说有问题时，先用它弄清楚。要几分钟，结果另外来信。只是看一两个文件，用 read_file 更快。" },
    ],
    actions: [
      { name: "look_code", level: "look", description: "看代码活具体改了什么，一行一行的。还在改的也能看。",
        params: Type.Object({ job: Type.String({ description: "哪个活改的，例如 J3" }), path: Type.Optional(Type.String({ description: "只看哪个文件或目录，从项目最外层写起" })), from_line: Type.Optional(Type.Integer({ description: "从第几行开始，长的时候分几次看", minimum: 1 })) }),
        preview: args => `看 ${args.job} 的改动`,
        async run({ job, path, from_line = 1 }, _id, _signal, log) {
          try {
            const sheet = find(job);
            const { project, base } = sheet;
            door.enter(project, "read", log);
            if (!base) return { ok: false, text: `${door.short(project)} 不是 git 仓库，或者还没有提交过，看不出改动。直接用 read_file 看文件` };
            const all = (busy.has(sheet.id) || !sheet.files ? touched(sheet)!.files : sheet.files).filter(file => !path || file === path || file.startsWith(`${String(path).replace(/\/$/, "")}/`));
            const hidden = all.filter(file => door.why(join(project, file)));
            const files = all.filter(file => !hidden.includes(file));
            const known = new Set(files.length ? git(project, "ls-tree", "-r", "-z", "--name-only", base, "--", ...files.map(file => `:(literal)${file}`)).out.split("\0") : []);
            const inHead = files.length ? git(project, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, "--", ...files.map(file => `:(literal)${file}`)).out : "";
            const fresh = files.filter(file => !known.has(file) && !inHead.includes(`+++ b/${file}`) && existsSync(join(project, file))).map(file => git(project, "diff", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", file).out);
            const notes = [...(hidden.length ? [`动了但不给看内容的（像是放密钥的）：${hidden.join("、")}`] : []), ...(files.some(file => file in sheet.loose) ? [`里面混着主人原来没提交的：${files.filter(file => file in sheet.loose).join("、")}`] : [])];
            const lines = [inHead, ...fresh].filter(Boolean).join("\n").split("\n");
            if (!lines[0]) return { ok: true, text: ["没有改动可看", ...notes].join("\n") };
            const shown = lines.slice(from_line - 1).join("\n").slice(0, SHOW);
            const next = from_line + shown.split("\n").length - 1;
            return { ok: true, text: [`${sheet.id} 在 ${door.short(project)} 的改动，共 ${lines.length} 行${from_line > 1 ? `，从第 ${from_line} 行起` : ""}`, ...notes, shown, ...(next < lines.length ? [`（后面还有，下次从第 ${next} 行看起）`] : [])].join("\n") };
          } catch (error) { return { ok: false, text: error instanceof Error ? error.message : String(error) }; }
        } },
    ],
  };
}
