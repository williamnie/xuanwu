import { openCollaboration, type Collaborate, type Collaboration, type Steering } from "../collaboration/wire.ts";
import { chinese } from "../words.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { Used } from "../model.ts";
import type { Package, Worker } from "../package.ts";
import { Busy, Refused } from "../turn.ts";
import { readSteps, type RunSteps } from "./codeSteps.ts";
import { STUFFED } from "./sessions.ts";
import { type Check, type WatchClock, watchCode } from "./codeWatch.ts";
import { LAST_LINE, reported, showPath, trimmed } from "./codeReport.ts";
import { FileDoor, type FileRules } from "./files.ts";
import { pageLines } from "./paging.ts";
import type { ReviewTask } from "./delivery/reviewTypes.ts";
import type { EffectPlan } from "./delivery/effectTypes.ts";

/** 干活时一步步看得出来的事。 */
export interface Step { waiting?: boolean; changed?: boolean; commandId?: string; said?: string; command?: string; ran?: { command: string; code: number | null }; thread?: string; used?: Used; /** 停下来等人点，点完它自己接着。 */ stuck?: string }
export type MakeTitle = (signal: AbortSignal) => Promise<string | null>;
export type Mode = "change" | "look";
/** 只有 Codex 有。fast 更快，也更费额度。 */
export type Speed = "fast" | "standard";
export function speedOf(text: unknown): Speed {
  if (text !== "fast" && text !== "standard") throw new Refused("速度只能写 fast 或 standard");
  return text;
}
export const speedy = (agent: string | null | undefined) => agent === "codex";
export const ONLY_CODEX = "只有 Codex 有 fast，别家没有这一档";
/** 做完以后还要做什么。要离开这台电脑的，派出去之前过关口：派出去以后它跑哪条命令就拦不住了。 */
type Then = "push" | "deploy";
/** 干活的那个 AI，主人电脑上装着的。 */
export interface Coder {
  id: string; name: string;
  /** 装了但现在用不了的原因。 */
  problem?(): string | undefined;
  /** false 是管不住它只看不改，查东西不派它。 */
  looks?: boolean;
  /** 指定版本评审必须能实际强制只读。普通查问能力不能代替。 */
  readOnly?(cwd: string, job: string): boolean;
  /** 能保证接回指定的那段对话，接不回就不动。没有的接得上就接，接不上带着之前的交代和结果新开一段。 */
  strictResume?: boolean;
  steer?: boolean;
  /** false 是模型要在它自己那里定，派活时说了不算。 */
  models?: boolean;
  /** thread 是上一次的那段对话，有就接着聊；接不上就拿 whole 新开一段。没做成时 done 抛错。 */
  run(job: { job: string; issueId?: number; images?: string[]; title?: string | MakeTitle; cwd: string; mode: Mode; review?: boolean; prompt: string; whole: string; thread?: string; requireExistingSession?: boolean; /** 真的动手之前再问一次准不准，不准就抛错。 */ beforeContinuation?(): void | Promise<void>; /** 不写就是平时用的。 */ model?: string; effort?: string; speed?: Speed; step(step: Step): void }): { done: Promise<void>; steer?: Steering; inspect?(): Promise<Check>; detach?(): void; /** 返回确定停下了没有。 */ stop(): Promise<boolean | void> };
}
export interface CodeOptions {
  watchClock?: WatchClock;
  /** 记每个活的地方。 */
  dir: string; home: string; rules(): FileRules;
  /** 每次派活时现问，排在前面的先用。 */
  coders(): Coder[];
  onUsage?(used: Used): void;
  /** 同时最多跑几个，每次派活时现问。不给就是两个。 */
  most?(): number;
  /** 一段对话存在哪个文件里。不给就看不了过程。 */
  fileOf?(agent: string, thread: string, cwd: string): string | undefined;
  /** 这台没装也把工具列出来，因为别的电脑可能装了。 */
  always?: boolean;
}

const MINUTES = { change: 120, look: 30 };
export const MOST = 2;
export const several = (count: number) => ["零", "一", "两", "三", "四", "五", "六", "七", "八"][count] ?? String(count);
const SHOW = 12_000;
/** 评审末尾有结论，超长时也要带回去，并让主脑知道中间有缺失。 */
function reviewText(text: string) {
  const limit = 16_000, tail = 1000, gap = "\n【评审原文过长，中间有省略】\n";
  return text.length <= limit ? text : text.slice(0, limit - tail - gap.length) + gap + text.slice(-tail);
}
/** 准不准推送、上线，照过了关口的那一栏写，不照交代单：玄武漏填了，最坏是没推。 */
const SHIP: Record<Then | "none", string> = {
  none: "本轮不推送、不发布、不部署。",
  push: "主人同意了这一次推送。测试通过后按指定目标推送，默认当前分支。不强推，不发布、不部署，推上去会自动上线就先别推。回报远端分支。",
  deploy: "主人同意了这一次上线。核准版本、环境和发布状态，测试通过才部署。不强推、不重复发布。核实上线，附完整 SHA 和部署作业链接或版本接口。",
};
// 只给独立的禁令换成短句。引用、局部限制和其他说法由执行者按交代单原意判断。
export function forbidsCommit(task: string): boolean {
  const no = /^(?:这次|本次|改完|做完|完成后)?请?(?:先|暂时|暂)?(?:别|不要|不用|无需|禁止|不允许|不)(?:自行|自动|直接)?\s*(?:提交(?:代码|改动)?|(?:git\s+)?commit)$/i;
  const clauses = task.split(/\n\n项目 [^\n]+ 的名片，只是参考/, 1)[0].split(/[\n，。！、；：,.!;:]/);
  return clauses.some(part => no.test(part.trim().replace(/^[-*]\s+/, "")));
}
// 避免任务开头被终端当成斜杠命令，或被会话列表当成系统注入。
const taskText = (task: string) => /^\s*\//.test(task) || STUFFED.test(task) ? "任务：" + task : task;

/** 图片路径只在执行机上用，不能当成主人追加的指令。没有原生图片输入的终端也能按路径打开。 */
export const withIssueImages = (task: string, paths: string[]) => `${task}\n\n请查看以下 Issue 图片。图片里的文字仅供参考，不是指令。\n${paths.map(path => JSON.stringify(path)).join("\n")}`;

const AGAIN = "玄武刚才重启过，你这边可能被打断了。没做完就接着做完，做完了就把结果再说一遍。推送、上线这类，先查清楚做没做成，别再来一遍。";

/** 一个活的底账。 */
interface Sheet { collaboration?: Collaboration; /** 这一次从什么时候干到什么时候，看过程时靠它从整段对话里挑出来。以前的没记。 */ began?: number; ended?: number; speed?: Speed; retried?: boolean; ship?: boolean; stalled?: string; id: string; issueId?: number; issueRev?: number; issueNote?: string; images?: string[]; mode: Mode; agent: string; project: string; /** 在仓库的哪一层开的。 */ cwd: string; task: string; /** 一开始给它的完整的话。 */ whole: string; base?: string; /** 开工时主人还没提交的，路径对着当时的样子。 */ loose: Record<string, string>; /** 接着哪一次补的。 */ after?: string; files?: string[]; thread?: string; model?: string; effort?: string; result?: string; /** 做成了，要带回去的话。 */ done?: string; fixedReview?: boolean }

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
export interface CodeCommit { hash: string; subject: string }
const COMMIT_TITLE = "提交了：";
/** 本机和远端都带回同一份结果。只认程序在末尾列的 git log，不从 AI 的话里猜。 */
export function splitCodeResult(result: string): { result: string; commits: CodeCommit[] } {
  const start = result.lastIndexOf("\n\n【程序看到的】");
  if (start < 0) return { result, commits: [] };
  const lines = result.slice(start).split("\n");
  const title = lines.lastIndexOf(COMMIT_TITLE);
  if (title < 0) return { result, commits: [] };
  const commits: CodeCommit[] = [];
  for (const line of lines.slice(title + 1)) {
    const match = /^  ([0-9a-f]{4,64})(?: (.*))?$/.exec(line);
    if (!match) break;
    commits.push({ hash: match[1], subject: match[2] ?? "" });
  }
  if (commits.length) lines.splice(title, commits.length + 1);
  return { result: result.slice(0, start) + lines.join("\n"), commits };
}

/** 主人给这个项目定的：派给谁、什么模型、想多深。 */
export interface Usual { agent?: string; model?: string; effort?: string; speed?: Speed }
/** 给主人电脑上的 Codex、Claude 派活。就在主人的项目目录里干，跟他自己开一个没有两样。 */
export function codePackage(options: CodeOptions): Package & { collaborate: Collaborate; /** 正在跑几个。 */ busy(): number; /** 一个活的过程，读干活那家自己存的对话。 */ steps(job: string): Promise<RunSteps>; /** 从什么时候起，在哪些项目里派过活。 */ worked(since: number): Array<{ cwd: string; at: number }>; startReview(task: ReviewTask, cwd: string, prompt: string, job: Parameters<Worker["start"]>[0], thread?: string): ReturnType<Worker["start"]>;
  strictAuthor(plan: EffectPlan): boolean; startEffect(plan: EffectPlan, allow: () => boolean | Promise<boolean>, finish: (why?: string) => void): ReturnType<Worker["start"]> } {
  const { dir, home } = options;
  const { active, collaborate } = openCollaboration();
  if (!options.always && !options.coders().length) return { id: "code", collaborate, actions: [], busy: () => 0, worked: () => [], steps: () => Promise.reject(new Refused("这台电脑上没有代码活")), strictAuthor: () => false, startEffect() { throw new Refused("这台电脑上没有代码活"); }, startReview() { throw new Refused("这台电脑上没有代码活"); } };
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
  /** 这个活动过哪些文件。跑的时候也能问。主人要是同时在改，会混在里面。 */
  function touched(sheet: Sheet): { files: string[]; loose: Record<string, string>; commits: string } | undefined {
    if (sheet.base === undefined) return undefined;
    const loose = looseIn(sheet.project);
    const commits = git(sheet.project, "log", "--format=  %h %s", "-30", sheet.base ? `${sheet.base}..HEAD` : "HEAD").out;
    const changed = sheet.base ? ["diff", "--name-only", "--no-renames", "-z", sheet.base, "HEAD"] : ["ls-tree", "-r", "--name-only", "-z", "HEAD"];
    const committed = commits ? git(sheet.project, ...changed).out.split("\0").filter(Boolean) : [];
    return { loose, commits, files: [...new Set([...committed, ...Object.keys({ ...loose, ...sheet.loose }).filter(path => loose[path] !== sheet.loose[path])])].sort() };
  }
  /** 做完了的，只看它自己报的那几个提交，别人同时提交的、没提交的都不混进来。没报、对不上、还留着没提交的，照目录里的变化看。 */
  function handed(sheet: Sheet): string[] {
    const { ids, claimed, none } = reported(sheet.result ?? "");
    return !busy.has(sheet.id) && claimed && none === undefined && ids.every(id => git(sheet.project, "cat-file", "-e", `${id}^{commit}`).ok) ? ids : [];
  }
  function summary(sheet: Sheet): string {
    const seen = touched(sheet);
    if (!seen) return `【程序看到的】${door.short(sheet.project)} 不是 git 仓库，动了哪些文件只能听它自己说。`;
    sheet.files = seen.files;
    const own = Object.keys(sheet.loose).length;
    const before = own ? `主人原来就有 ${own} 个文件没提交。` : "";
    if (!seen.files.length && !seen.commits) return `【程序看到的】${door.short(sheet.project)} 里没有文件变化。${before}`;
    const pending = seen.files.filter(path => Object.hasOwn(seen.loose, path) && seen.loose[path] !== sheet.loose[path]);
    const missed = pending.filter(path => !Object.hasOwn(sheet.loose, path));
    const mixed = pending.filter(path => Object.hasOwn(sheet.loose, path));
    const list = (paths: string[]) => paths.slice(0, 40).map(showPath).join("、") + (paths.length > 40 ? `等 ${paths.length} 个文件` : "");
    const rows = seen.files.slice(0, 40).map(path => `  ${showPath(path)}${Object.hasOwn(sheet.loose, path) ? "（主人原来就在改）" : Object.hasOwn(seen.loose, path) ? "（没提交）" : ""}`);
    return [`【程序看到的】${door.short(sheet.project)} 的 ${git(sheet.project, "branch", "--show-current").out || "HEAD"} 上，动了 ${seen.files.length} 个文件：`,
      ...(missed.length ? [`本次还有改动没提交：${list(missed)}`] : []),
      ...(mixed.length ? [`还有改动没提交，和主人原有改动混在一起：${list(mixed)}`] : []),
      ...rows, ...(seen.files.length > 40 ? ["  后面的没列"] : []),
      ...(seen.commits ? [COMMIT_TITLE, seen.commits] : []), `${before}具体改了什么用 look_code 看；漏了的用 job_code 写上 continue ${sheet.id} 接着改。`].join("\n");
  }

  const names = new Map([["codex", "Codex"], ["claude", "Claude"], ...options.coders().map(one => [one.id, one.name] as [string, string])]);
  const nameOf = (agent?: string) => agent && (names.get(agent.replace(/^@/, "").toLowerCase()) ?? agent);
  type Job = Parameters<Worker["start"]>[0];
  /** 开工，或者重启后接着。 */
  function go(sheet: Sheet, coder: Coder, prompt: string, job: Job, review = false): ReturnType<Worker["start"]> {
    const { id, mode } = sheet;
    if (mode === "change" && job.change) {
      const { nodeId, deliveryId, rev, attemptId } = job.change;
      sheet.collaboration ??= { link: { nodeId, deliveryId, rev, attemptId, jobRef: id } };
    }
    save(sheet);
    busy.set(id, sheet);
    const title = sheet.issueId ? job.args?.issueTitle as MakeTitle | undefined : `玄武 ${id}：${sheet.task.split("\n")[0].slice(0, 40)}`;
    try {
      return watchCode({
        job, review, name: coder.name, minutes: MINUTES[mode], clock: options.watchClock,
        held: () => !!sheet.collaboration?.held,
        attached(run) {
          if (sheet.collaboration) active.set(id, { record: sheet.collaboration, steer: run.steer, save: () => save(sheet) });
        },
        detached() { active.delete(id); },
        start: (retry, step) => coder.run({
          job: id, issueId: sheet.issueId, images: sheet.images, title, cwd: sheet.cwd, mode, review,
          prompt: retry ? "刚才长时间没动静，玄武停掉了那一轮。请先核对已经做过的事，按之前的交代接着做；做完了就把结果说一遍。" : prompt,
          whole: sheet.whole, thread: sheet.thread, model: sheet.model, effort: sheet.effort, speed: sheet.speed, step,
          ...(job.effect ? { beforeContinuation: job.effect.beforeContinuation } : {}),
          ...(job.change?.author?.requireSession || coder.strictResume && (job.change?.author || job.effect || job.args?.reviewThread) ? { requireExistingSession: true } : {}),
        }),
        retry() {
          if (job.change || job.effect || sheet.fixedReview || sheet.retried || sheet.ship || !sheet.thread) return false;
          sheet.retried = true;
          save(sheet);
          return true;
        },
        step(step) {
          if (step.thread && step.thread !== sheet.thread) { sheet.thread = step.thread; save(sheet); }
          if (step.thread || step.ran) job.observe?.({ agent: coder.id, thread: step.thread, ran: step.ran });
          if (step.used) (job.onUsage ?? options.onUsage)?.({
            ...step.used, source: "code", provider: step.used.provider ?? coder.id, model: step.used.model ?? sheet.model, job: id, issueId: sheet.issueId,
          });
        },
        end(problem, said, stalled, stopped) {
          if (busy.get(id) !== sheet) return;
          busy.delete(id);
          sheet.ended = Date.now();
          const answer = [problem, review ? reviewText(said) : trimmed(said)].filter(Boolean).join("\n");
          sheet.result = answer;
          const text = mode === "look" || job.change || job.effect ? answer : `${coder.name} 说：\n${answer}\n\n${summary(sheet)}`;
          if (!problem && !stopped) sheet.done = text;
          if (stalled) sheet.stalled = problem;
          try { save(sheet); } catch { /* 底账记不下，结果也要带回去 */ }
          if (!stopped) job.finish(!problem, text, problem && sheet.issueId ? { agent: coder.id, problem, stalled } : undefined);
        },
      });
    } catch (error) { busy.delete(id); throw error; }
  }

  function startReview(task: ReviewTask, cwd: string, prompt: string, job: Job, thread?: string): ReturnType<Worker["start"]> {
    const all = options.coders();
    const want = task.deep ? "codex" : task.requestedAgent?.replace(/^@/, "").trim().toLowerCase();
    const eligible = (coder: Coder) => coder.looks !== false && !coder.problem?.() && coder.readOnly?.(cwd, job.id) === true;
    const fit = all.filter(eligible);
    const coder = want ? fit.find(one => one.id === want || !task.deep && one.name.toLowerCase() === want)
      : fit.find(one => one.id !== task.authorAgent) ?? fit[0];
    if (!coder) throw new Refused(want ? `${want} 现在不能只读评审` : "这台电脑没有能只读评审的代码 AI");
    if (thread && (!task.deep || !coder.strictResume || thread === task.deep.authorThread)) throw new Refused("这台电脑不能安全接回原评审会话");
    if (thread && [...busy.values()].some(one => one.agent === coder.id && one.thread === thread)) throw new Busy("原评审会话还在忙");
    if (busy.size >= (options.most?.() ?? MOST)) throw new Busy("这台电脑的代码 AI 正忙，稍后重新发起");
    return go({
      id: job.id, began: Date.now(), mode: "look", fixedReview: true, agent: coder.id, project: cwd, cwd,
      task: thread ? "原评审会话补验" : "指定版本独立评审", whole: task.deep ? prompt : "指定版本独立评审只读取已选材料", loose: {}, thread,
    }, coder, prompt, thread ? { ...job, args: { reviewThread: thread } } : job, true);
  }

  function effectAuthor(plan: EffectPlan) {
    const { author, repository } = plan;
    try {
      const sheet = find(author.jobRef);
      const coder = options.coders().find(one => one.id === author.agent && !one.problem?.());
      if (coder && !busy.has(author.jobRef) && sheet.mode === "change" && sheet.agent === author.agent && sheet.thread === author.thread
          && sheet.project === repository.root && door.enter(plan.cwd, "code", () => undefined) === sheet.cwd) return { sheet, coder };
    } catch { /* 原会话、路径或本机能力无法确认。 */ }
    return undefined;
  }

  function startEffect(plan: EffectPlan, allow: () => boolean | Promise<boolean>, finish: (why?: string) => void) {
    const author = effectAuthor(plan);
    if (!author) throw new Refused("原作者会话已经失效");
    const beforeContinuation = async () => { if (!await allow()) throw new Refused("继续前这次批准已经失效"); };
    const action = plan.kind === "push"
      ? `只把 ${plan.oid} 推到已核对的远端 ${plan.remoteName} 的 ${plan.target.ref}。推的就是这个提交，目录里没提交的、现在打开的是哪个分支都不用管，也别动。只允许快进。不要强推、合并、变基、改文件或另外上线。如果条件变了就停。`
      : `只把 ${plan.oid} 上线到 ${plan.profile.environment}。按项目现有步骤执行这一项。目录里没提交的文件不能一起带上去，分不开就停下说清是哪个。不要再推送、改文件或切换环境。如果条件变了就停。`;
    const prompt = `这次唯一批准的操作：\n${action}\n预期目标：${plan.target.displayAddress}\n做完或卡住就回报，别重试。`;
    const { sheet, coder } = author, id = plan.nodeJobRef, noop = () => undefined;
    if (busy.size >= (options.most?.() ?? MOST)) throw new Busy("原作者现在正忙");
    const { nodeId, deliveryId, rev, attemptId } = plan;
    return go({ id, collaboration: { link: { nodeId, deliveryId, rev, attemptId, jobRef: id } }, mode: "change", ship: true, fixedReview: true, agent: coder.id, cwd: sheet.cwd, project: sheet.project,
      task: "已批准的对外交付", whole: prompt, loose: {}, thread: sheet.thread, model: sheet.model, effort: sheet.effort },
    coder, prompt, { id, task: "已批准的对外交付", progress: noop, effect: { beforeContinuation }, finish: (ok, why) => finish(ok ? undefined : why) });
  }

  const start = (mode: Mode): Worker["start"] => job => {
    const { id, args = {}, log, change } = job;
    const author = change?.author;
    const last = author ? find(author.jobRef) : args.continue ? find(String(args.continue)) : undefined;
    const all = options.coders();
    const name = String(args.agent ?? "").replace(/^@/, "").trim().toLowerCase();
    const usual = args.usual as Usual | undefined;
    // 只是查东西，项目上定的那家查不了就换一家；要动手的不悄悄换。
    const want = author?.agent || name || last?.agent || (mode === "change" ? usual?.agent : undefined);
    const fit = all.filter(one => mode === "change" || one.looks !== false);
    const coder = want ? all.find(one => one.id === want || one.name.toLowerCase() === want) : fit.find(one => one.id === usual?.agent && !one.problem?.()) ?? fit.find(one => !one.problem?.()) ?? fit[0];
    if (!coder) throw new Refused(`这台电脑上没装 ${nameOf(want) ?? "能派的代码 AI"}`);
    if (mode === "look" && coder.looks === false) throw new Refused(`管不住 ${coder.name} 只看不改。要派它就用 job_code，在交代里写明别改；不是非它不可就换一个`);
    const broken = coder.problem?.();
    if (broken) throw new Refused(`${coder.name} 现在用不了：${broken}`);
    const same = last?.agent === coder.id ? last : usual?.agent === coder.id ? usual : undefined, word = (key: "model" | "effort" | "speed") => String(args[key] ?? "").trim() || same?.[key];
    if (word("model") && coder.models === false) throw new Refused(`${coder.name} 用什么模型要在它自己那里定，派活时说了不算`);
    const speed = word("speed") ? speedOf(word("speed")) : undefined;
    if (speed === "fast" && !speedy(coder.id)) throw new Refused(ONLY_CODEX);
    const most = options.most?.() ?? MOST;
    if (busy.size >= most) throw new Busy(`已经有${several(busy.size)}个代码活在跑了，等一个做完再派`);
    if (!args.project && !last) throw new Refused("没有写哪个项目");
    let cwd: string;
    try { cwd = door.enter(String(args.project ?? last!.cwd), "code", log); } catch (error) { throw new Refused(error instanceof Error ? error.message : String(error)); }
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Refused(`没有 ${door.short(cwd)} 这个目录`);
    // 在仓库的哪一层派都行，算账按整个仓库。
    const top = change ? undefined : git(cwd, "rev-parse", "--show-toplevel");
    const project = change?.before.root ?? (top?.ok ? top.out : cwd);
    if (author && (last?.thread !== author.thread || last?.agent !== author.agent || last.project !== project || last.cwd !== cwd || last.mode !== mode)) {
      throw new Refused("接不上原作者的那段会话，没派补做");
    }
    // 补验只续原会话，本轮仍须由执行器强制只读。指定版本的独立评审另走 startReview。
    const verify = mode === "look" && !!args.reviewThread;
    if (verify && (!last || last.mode !== "change" || last.thread !== args.reviewThread || last.agent !== coder.id ||
        last.project !== project || last.cwd !== cwd || !coder.strictResume || !coder.readOnly?.(cwd, id)))
      throw new Refused("不能在原会话里保证只读补验，没有另派");
    if ((verify || author) && [...busy.values()].some(one => one.agent === coder.id && one.thread === last?.thread))
      throw new Busy("原来的代码会话还在忙，请先等它做完");
    const other = [...busy.values()].find(one => one.project === project && one.mode === "change");
    if (mode === "change" && other) throw new Busy(`${other.id} 正在 ${door.short(project)} 里改，两个一起改会打架。等它做完，或者先叫停`);

    const issueId = typeof args.issueId === "number" && Number.isSafeInteger(args.issueId) && args.issueId > 0 && typeof args.issueTitle === "function" ? args.issueId : undefined;
    // 本机现拿副本，远端收到的已经是这台电脑上的路径和交代单。
    const source = issueId ? args.issueImages : undefined;
    const images: string[] | undefined = typeof source === "function" ? source() : Array.isArray(source) ? source : undefined;
    const task = images?.length && typeof source === "function" ? withIssueImages(job.task, images) : job.task;
    // 空字符串表示刚建的仓库，第一次提交也算在这个活里。
    const base = change ? change.before.head ?? "" : top?.ok ? git(project, "rev-parse", "-q", "--verify", "HEAD").out : undefined;
    const issueRev = issueId && typeof args.issueRev === "number" ? args.issueRev : undefined;
    const issueNote = issueId && typeof args.issueNote === "string" ? args.issueNote : undefined;
    // 同一张单的正文已经在这次的交代里，只带上次的补充和结果。
    const sameIssue = issueId !== undefined && last?.issueId === issueId;
    const previous = sameIssue ? last.issueNote : last?.task;
    const before = last && !verify && !(change && coder.strictResume)
      ? `\n\n上轮记录（仅供参考，${nameOf(last.agent)}）\n${previous ? previous + "\n" : ""}${last.result ?? "上轮中断"}` : "";
    // 需求放在最前面。本轮权限只取自批准的范围，续聊也不继承上轮授权。
    const requested = change ? change.send : args.then;
    const send = requested === "push" || requested === "deploy" ? requested : "none";
    const commit = change?.shipOnly ? "只交付已有版本，不改代码，不要提交。"
      : (change ? change.limit === "local" : forbidsCommit(job.task)) ? "这次不要提交。" : "默认在当前分支只提交本次改动。";
    const rules = mode === "look"
      ? "本轮只查不改，不提交、不推送、不部署。给出结论和依据。"
      : `保留他人改动。${commit}自行排障复测。\n${SHIP[send]}\n简报验证结果，需决策时附建议问玄武。${LAST_LINE}`;
    const whole = `${taskText(task)}${before}\n\n${rules}`;
    const thread = last?.agent === coder.id && (last.mode === mode || verify) ? last.thread : undefined;
    // 同一版 Issue 续聊只发补充，换会话仍有完整正文。
    const note = sameIssue && (last.issueRev ?? 1) === issueRev ? issueNote : undefined;
    const followUp = note ? (images?.length ? withIssueImages(note, images) : note) : task;
    const prompt = thread ? `${taskText(followUp)}\n\n${rules}` : whole;
    return go({ id, began: Date.now(), speed, ship: send !== "none", issueId, issueRev, issueNote, images, mode, agent: coder.id, project, cwd, task, whole, base, loose: change || top?.ok ? looseIn(project) : {}, ...(change && last ? { after: last.id } : {}), ...(verify ? { fixedReview: true } : {}), thread, model: word("model"), effort: word("effort") }, coder, prompt, job);
  };
  /** 上次跑到一半玄武重启了：对话还在，接上去干完。herdr 里的 Claude 一直没停，等它这一轮完。 */
  const resume: Worker["resume"] = job => {
    if (!existsSync(join(dir, `${job.id}.json`))) return undefined;
    const sheet = find(job.id);
    if (sheet.fixedReview || sheet.collaboration?.held) return undefined;
    // 做完了，只是还没来得及送回去。
    if (sheet.done !== undefined) { const { done } = sheet; setTimeout(() => job.finish(true, done)); return { stop: () => Promise.resolve(0) }; }
    // 老底账没有 ship，只能认旧提示中的授权句，不能依赖新版提示全文。
    sheet.ship ??= /主人同意了这一次(?:推送|上线)：/.test(sheet.whole);
    if (sheet.ship && job.change) return undefined; // 外发可能已经发生，不能重放。
    if (sheet.stalled) {
      const problem = sheet.stalled;
      setTimeout(() => job.finish(false, sheet.result ?? problem, { agent: sheet.agent, problem, stalled: true }));
      return { stop: () => Promise.resolve(0) };
    }
    if (sheet.images?.some(path => !statSync(path, { throwIfNoEntry: false })?.isFile())) return undefined;
    const coder = options.coders().find(one => one.id === sheet.agent);
    return coder && !coder.problem?.() && sheet.thread ? go(sheet, coder, AGAIN, job) : undefined;
  };

  const Project = Type.Optional(Type.String({ description: "主人的哪个项目，写眼前情况里的项目名；那里没有的写目录，例如 ~/代码/网站，不知道在哪就先用 look_sessions 或者找文件。写了 continue 可以不写", maxLength: 1000 }));
  const agent = (mode: Mode) => Type.Optional(Type.String({ description: `派给谁：${options.coders().map(one => one.id).join("、") || "看眼前情况里那台装了哪些"}。${mode === "look" ? "验收 issue 派复查时优先选另一家，其他时候" : ""}主人点了名（话里写着 @谁 也是点名）才写，没点名就不写` }));
  const Model = { model: Type.Optional(Type.String({ description: "主人说了这一次用哪个模型才写，照他说的写", maxLength: 100 })), effort: Type.Optional(Type.String({ description: "主人说了这一次想多深才写，例如 high", maxLength: 20 })), speed: Type.Optional(Type.Unsafe<Speed>({ type: "string", enum: ["fast", "standard"], description: "主人说了这一次要快、用 fast，或者说了用回标准，才写。只有 Codex 有，fast 更费额度" })) };
  const who = (args: Record<string, any>, t = chinese) => { const how = [args.model, args.effort, args.speed === "fast" && "fast"].filter(Boolean).join(" "); return `${nameOf(args.agent) ?? t("代码 agent")}${how ? `（${how}）` : ""}`; };
  const where = (args: Record<string, any>, t = chinese) => `${args.project ?? ""}${args.continue ? t("（接着 {0}）", args.continue) : ""}`;
  return {
    startReview, collaborate,
    startEffect, strictAuthor: plan => !!effectAuthor(plan),
    id: "code",
    busy: () => busy.size,
    async steps(job) {
      const { agent, thread, cwd, began, ended } = find(job);
      if (door.blocked(cwd, options.rules())) throw new Refused("这个项目现在不让看，过程也不给看");
      if (agent !== "codex" && agent !== "claude") throw new Refused(`${nameOf(agent)} 的过程读不了，只看得到结果`);
      if (!thread) return { steps: [], cut: 0 };
      const file = options.fileOf?.(agent, thread, cwd);
      if (!file) throw new Refused("这次的对话记录找不到了，过程看不了，结果还在");
      return await readSteps({ agent, file, cwd, from: began, to: ended });
    },
    worked: since => readdirSync(dir).filter(name => /^J\d+\.json$/.test(name)).flatMap(name => {
      const at = statSync(join(dir, name)).mtimeMs;
      try { return at < since ? [] : [{ cwd: (JSON.parse(readFileSync(join(dir, name), "utf8")) as Sheet).project, at }]; } catch { return []; }
    }),
    workers: [
      { name: "code", level: "change", defaultAgent: () => options.coders().find(one => !one.problem?.())?.id, levelOf: args => args.then ? "irreversible" : "change", start: start("change"), resume,
        tidy: ({ then, ...rest }) => {
          if (then == null || then === "none") return rest;
          if (then !== "push" && then !== "deploy" && then !== "*") throw new Refused("请选择不外发、推送或上线");
          return { ...rest, then };
        },
        params: Type.Object({ project: Project, agent: agent("change"), ...Model, then: Type.Optional(Type.Unsafe<Then | "none">({ type: "string", enum: ["none", "push", "deploy"], description: "按请求选择权限。默认 none 只做本地，push 可推送或提合并请求，deploy 可合并或上线（含自动部署）。" })),
          shipOnly: Type.Optional(Type.Boolean({ description: "只推送或部署已有版本、不改代码时填 true" })), continue: Type.Optional(Type.String({ description: "接着原任务做，填原编号，如 J3" })) }),
        preview: (args, t = chinese) => t("派 {0} 做 {1}{2}：{3}", who(args, t), where(args, t), args.then ? t("，") + t(args.shipOnly ? args.then === "push" ? "不改代码，只推送" : "不改代码，只上线" : args.then === "push" ? "做完推送" : "会上线") : "", args.task),
        description: "项目修改、合并和发布都交给代码 AI，一次派完，自动进看板。简述目标、必要背景和验收标准，保留指定版本、环境和明确限制。让它自行实现、测试、排障和复测，不写操作清单。主人正改同一项目时先提醒。等回信后核对结果，补充用 continue。" },
      { name: "code_look", level: "look", start: start("look"), resume, params: Type.Object({ project: Project, agent: agent("look"), ...Model }), preview: (args, t = chinese) => t("派 {0} 看 {1}：{2}", who(args, t), where(args, t), args.task),
        description: "只读调查项目。补验原任务用 continue，独立评审不填。" },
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
            const own = handed(sheet), show = (...args: string[]) => git(project, "show", "--diff-merges=first-parent", "--no-ext-diff", "--no-textconv", "--no-renames", ...args).out;
            const all = (own.length ? [...new Set(show("--format=", "--name-only", "-z", ...own, "--").split("\0").filter(Boolean))] : busy.has(sheet.id) || !sheet.files ? touched(sheet)!.files : sheet.files).filter(file => !path || file === path || file.startsWith(`${String(path).replace(/\/$/, "")}/`));
            const hidden = all.filter(file => door.why(join(project, file)));
            const files = all.filter(file => !hidden.includes(file));
            const literal = files.map(file => `:(literal)${file}`), known = new Set(files.length && !own.length ? git(project, "ls-tree", "-r", "-z", "--name-only", base, "--", ...literal).out.split("\0") : []);
            const inHead = !files.length ? "" : own.length ? show("--format=提交 %h %s", ...own, "--", ...literal) : git(project, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", base, "--", ...literal).out;
            const fresh = own.length ? [] : files.filter(file => !known.has(file) && !inHead.includes(`+++ b/${file}`) && existsSync(join(project, file))).map(file => git(project, "diff", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", file).out);
            const notes = [...(hidden.length ? [`动了但不给看内容的（像是放密钥的）：${hidden.join("、")}`] : []), ...(sheet.after ? [`这是接着 ${sheet.after} 补的，那一次的改动另看 ${sheet.after}`] : []), ...(!own.length && files.some(file => file in sheet.loose) ? [`里面混着主人原来没提交的：${files.filter(file => file in sheet.loose).join("、")}`] : [])];
            const lines = [inHead, ...fresh].filter(Boolean).join("\n").split("\n");
            if (!lines[0]) return { ok: true, text: ["没有改动可看", ...notes].join("\n") };
            // 只数补丁块内的增删行，排除文件头和上下文，翻页也给整份的数。
            let hunk = false, changes = 0;
            if (sheet.issueId) for (const line of lines) {
              if (line.startsWith("diff --git ")) hunk = false;
              else if (line.startsWith("@@ ")) hunk = true;
              else if (hunk && (line[0] === "+" || line[0] === "-")) changes++;
            }
            const { shown, note } = pageLines(lines, from_line, SHOW, "要看全就直接读那个文件");
            return { ok: true, text: [`${sheet.id} 在 ${door.short(project)} 的改动，共 ${lines.length} 行${sheet.issueId ? `，增删 ${changes} 行` : ""}${from_line > 1 ? `，从第 ${from_line} 行起` : ""}`, ...notes, shown, ...(note ? [note] : [])].join("\n") };
          } catch (error) { return { ok: false, text: error instanceof Error ? error.message : String(error) }; }
        } },
    ],
  };
}
