import { MINUTE } from "../clock.ts";
import type { Worker } from "../package.ts";
import type { Coder, Step } from "./code.ts";

export interface WatchClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}
const real: WatchClock = { now: Date.now, after(ms, fn) {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
} };
const QUIET = 15 * MINUTE, WINDOW = 20 * MINUTE;
export type Check = { status: "waiting" | "quiet" } | { status: "completed"; said?: string } | { status: "failed"; problem: string };
type Job = Parameters<Worker["start"]>[0];
type Run = ReturnType<Coder["run"]>;
type Command = { at: number; command: string; code: number | null };

/** 和 activeRunProgressWatch 一样，只看最近 20 分钟，同命令同退出码，后来成功了就不报。 */
function warning(commands: Command[], changed: number, since: number) {
  const counts = new Map<string, number>(), latest = new Map<string, number | null>();
  let repeated = "", most = 0;
  for (const { command, code } of commands) {
    latest.set(command, code);
    if (!command || !code) continue;
    const key = code + "\0" + command, count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > most) { most = count; repeated = command; }
  }
  if (most >= 4 && latest.get(repeated) !== 0) return `可能在打转：同一条命令失败了 ${most} 次（${repeated.slice(0, 60)}）`;
  if (commands.length >= 40 && changed < since) return `可能在打转：跑了 ${commands.length} 条命令，还没改文件`;
  return "";
}

interface Watch {
  clock?: WatchClock;
  review?: boolean;
  minutes: number;
  name: string;
  job: Job;
  start(retry: boolean, step: (one: Step) => void): Run;
  retry(): boolean;
  attached?(run: Run): void;
  detached?(): void;
  held?(): boolean;
  step(one: Step): void;
  end(problem: string, said: string, stalled: boolean, stopped: boolean): void;
}

/** 在干活的电脑上计时。两次尝试共用原来的总时限、项目占位和活号。 */
export function watchCode(o: Watch): ReturnType<Worker["start"]> {
  const { clock = real, job, name } = o;
  const began = clock.now();
  let current: Run, cancelCheck = () => {}, cancelLimit = () => {}, cancelMark = () => {}, cancelAgain = () => {};
  let closed = false, stopped = false, late = false, unsure = false, cutting: Promise<boolean> | undefined;
  let said = "", last = `${name} 开工了`;
  const close = () => {
    closed = true;
    cancelCheck(); cancelLimit(); cancelMark(); cancelAgain();
    o.detached?.();
    current?.detach?.();
  };
  function end(problem: string, stalled = false) {
    if (closed) return;
    close();
    o.end(problem, said, stalled, stopped);
  }

  // stop 里可能先收到 done，随后清理终端才失败。以清理结果为准，不能让 done 抢先放行。
  function cut() {
    if (cutting) return cutting;
    cancelCheck(); cancelMark();
    const run = current;
    cutting = Promise.resolve().then(() => run.stop()).then(sure => {
      // 有的执行器只负责发停止信号，不返回是否已停。进程退出前仍要占着项目。
      if (sure !== undefined) return sure;
      return run.done.then(() => true, () => true);
    }, () => false);
    return cutting;
  }
  async function interrupt() {
    const sure = await cut();
    if (closed) return;
    if (!sure) {
      if (!stopped) job.progress(`还不能确定 ${name} 停干净了，同项目的活先等着。停在：${last}`);
      // 过一分钟再停一次，直到确认。不然这个项目要等玄武重启才放行。
      if (!unsure) { unsure = true; cancelAgain = clock.after(MINUTE, recut); }
      return;
    }
    if (stopped) return end("");
    if (late) return end(`跑了 ${o.minutes} 分钟还没完，停掉了`);
    try {
      if (!o.retry()) return end(`${name} 15 分钟没动静，已停下，不再自动重试。停在：${last}`, true);
      current.detach?.();
      cutting = undefined;
      launch(true);
    } catch (error) {
      end(`卡住后没能接着做：${message(error)}。停在：${last}`, true);
    }
  }

  /** 上次没确认停下，再停一次。 */
  function recut() {
    if (closed || !unsure) return;
    cancelAgain();
    unsure = false;
    cutting = undefined;
    void interrupt();
  }

  function launch(retry: boolean) {
    let version = 0, heard = clock.now(), waiting = false;
    const running = new Map<string, number>(), commands: Command[] = [];
    let changed = -Infinity, mark = "";
    said = "";
    const display = () => job.progress(mark ? `${mark}。最近一步：${last}` : last);
    if (retry) job.progress(`${name} 15 分钟没动静，已停下，接着原来的对话再试一次`);
    else display();
    function refresh() {
      const since = clock.now() - WINDOW;
      while (commands.length && commands[0].at < since) commands.shift();
      const before = mark;
      mark = since >= began ? warning(commands, changed, since) : "";
      // 满 20 分钟，或命令、文件改动滑出窗口时，即使没再跑命令也更新看板。
      cancelMark();
      if (commands.length >= 4) {
        const next = since < began ? began : Math.min(commands[0].at, changed >= since ? changed : Infinity) + 1;
        cancelMark = clock.after(next - since, () => {
          if (!closed && !cutting && refresh()) display();
        });
      }
      return before !== mark;
    }
    let active = true;
    const run = o.start(retry, one => {
      // 叫停、断开时可能才收到最后一笔用量。只记账，不再更新进度。
      if (closed || !active || cutting) {
        if (one.used) o.step({ used: one.used });
        return;
      }
      heard = clock.now();
      version++;
      o.step(one);
      if (one.stuck) { waiting = true; last = one.stuck; job.note?.(last); }
      if (one.waiting !== undefined) waiting = one.waiting;
      if (one.said || one.command || one.ran) waiting = false;
      if (one.said) { said = one.said; last = `${name}：${said.split("\n")[0].slice(0, 100)}`; }
      if (one.command) {
        const key = one.commandId || one.command;
        running.set(key, (running.get(key) ?? 0) + 1);
        last = `${name} 在跑：${one.command.slice(0, 100)}`;
        job.log?.("command", "start", { command: one.command.slice(0, 2000) });
      }
      if (one.ran) {
        const { command, code } = one.ran, key = one.commandId || command;
        const left = (running.get(key) ?? 0) - 1;
        if (left > 0) running.set(key, left); else running.delete(key);
        commands.push({ command: command.replace(/\s+/g, " ").trim(), code, at: heard });
        last = `${name} 跑过：${command.slice(0, 100)}${code === null ? "" : `（退出码 ${code}）`}`;
        job.log?.("command", "end", { command: command.slice(0, 200), code });
      }
      if (one.changed) changed = heard;
      const update = (one.ran || one.changed) && refresh();
      if (update || one.stuck || one.said || one.command || one.ran) display();
    });
    current = run;
    o.attached?.(run);
    const finished = (why: string) => {
      if (closed || run !== current) return;
      if (cutting) return recut();
      if (o.review && !said.trim()) return end(why || `${name} 没有留下最终评审意见`);
      end(why || (said ? "" : `${name} 什么都没说就结束了`));
    };
    run.done.then(() => finished(""), error => finished(message(error)));
    const arm = (ms: number) => { cancelCheck = clock.after(ms, () => void check()); };
    async function check() {
      if (closed || cutting || current !== run) return;
      const left = heard + QUIET - clock.now();
      if (left > 0) return arm(left);
      if (refresh()) display();
      const seen = version;
      let result: Check | undefined;
      try { result = await run.inspect?.(); } catch { result = { status: "waiting" }; }
      if (closed || cutting || current !== run) return;
      if (version !== seen) return arm(Math.max(0, heard + QUIET - clock.now()));
      if (result?.status === "completed") {
        said = result.said || said;
        if (!said && !o.review) said = `${name} 已经做完了，没有留下最后的回复`;
        return finished("");
      }
      if (result?.status === "failed") return end(result.problem);
      if (o.held?.() || running.size || waiting || result?.status === "waiting") return arm(QUIET);
      active = false;
      await interrupt();
    }
    arm(QUIET);
  }
  try { launch(false); } catch (error) { close(); throw error; }
  cancelLimit = clock.after(o.minutes * MINUTE, () => {
    if (o.held?.()) return; // 保留现场，仍可明确要求强制中断。
    late = true;
    if (!closed && !cutting) void interrupt();
  });
  return { pause: close, async stop() {
    stopped = true;
    if (closed) return 0;
    if (unsure) recut(); else void interrupt();
    const result = cut().then(sure => {
      if (!sure) return 1;
      end("");
      return 0;
    });
    return Promise.race([result, Bun.sleep(10_000).then(() => 1)]);
  } };
}

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
