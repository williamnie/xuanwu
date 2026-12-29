import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ensureHerdrServer } from "../../providers/claude/herdrServer.ts";
import { herdrRequest, type HerdrRpc, herdrSession, herdrSocket } from "../../providers/claude/herdrTransport.ts";
import { herdrVersion, herdrVersionSupported } from "../../providers/claude/herdrVersion.ts";
import type { Coder } from "./code.ts";

/** herdr 认得、老版本没专门接过的：编号就是 herdr 的叫法。bin 是命令名，args 是不逐条问的开关，只写了核对过的。 */
export const KINDS: Record<string, { name: string; bin?: string; args?: string[] }> = {
  hermes: { name: "Hermes", args: ["--yolo"] }, gemini: { name: "Gemini" }, opencode: { name: "OpenCode" }, cursor: { name: "Cursor", bin: "cursor-agent" }, copilot: { name: "Copilot" },
  kimi: { name: "Kimi" }, qwen: { name: "Qwen" }, grok: { name: "Grok" }, amp: { name: "Amp" }, droid: { name: "Droid" }, devin: { name: "Devin" }, cline: { name: "Cline" }, kiro: { name: "Kiro", bin: "kiro-cli" },
  kilo: { name: "Kilo" }, omp: { name: "omp" }, mastracode: { name: "Mastra Code" }, letta: { name: "Letta" }, maki: { name: "Maki" }, muse: { name: "Muse", bin: "muse-cli" },
};

/** 主人自己装的命令在哪。玄武依赖里自带的那些（node_modules/.bin 里也有 pi、qodercli）不算。 */
export const ownPath = (path = Bun.env.PATH ?? "") => path.split(":").filter(one => !/\/node_modules\/\.bin\/?$/.test(one)).join(":");
export const installed = (bin: string, path?: string) => Bun.which(bin, { PATH: ownPath(path) });

/** 终端不认的控制字符去掉；斜杠开头的会被当成命令。 */
export const clean = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").replace(/^\s*\//, "（）/");
/** 自己开的终端都叫这个开头，跟线上玄武、别的数据目录分得开。 */
const prefix = (dir: string) => `core-${Bun.hash(dir).toString(16).padStart(4, "0").slice(-4)}-`;

interface Options { id: string; name: string; dir: string; rpc: HerdrRpc; args(): string[]; /** 多久看一眼，毫秒。 */ pace?: number }
/** 在 herdr 里开一个真终端干活。herdr 只说得出忙不忙，所以要它把结果写进文件：文件有了、终端也空下来了才算完。 */
export function terminalCoder({ id, name, dir, rpc, args, pace = 1000 }: Options): Coder {
  const status = (target: string) => rpc("agent.get", { target }).then(({ agent }) => agent as { agent_status: string; pane_id: string }, error => { if (error?.code === "agent_not_found") return undefined; throw error; });
  const screen = (target: string) => rpc("agent.read", { target, source: "visible" }).then(({ read }) => String(read?.text ?? ""), () => "");
  return { id, name, looks: false, models: false, run({ job, cwd, prompt, whole, thread, step, beforeContinuation, requireExistingSession }) {
    const mine = `${prefix(dir)}${id}-${job.toLowerCase()}`, file = join(dir, `${job}-result.md`);
    let pane = "", working = false, stopped = false, shutting: Promise<boolean> | undefined;
    const shut = () => shutting ??= rpc("pane.close", { pane_id: pane }).then(() => true, () => false);
    const alive = () => { if (stopped) throw new Error("主人叫停"); };

    const open = async () => {
      mkdirSync(dir, { recursive: true });
      pane = String((await rpc("workspace.create", { cwd, label: `玄武 ${name} ${job}`, focus: false, env: { HOME: Bun.env.HOME ?? "", PATH: ownPath(), XUANWU_MANAGED_EXECUTION: "1" } })).root_pane?.pane_id ?? "");
      if (!pane) throw new Error("herdr 没有开出终端");
      alive();
      // 起来就停在“是否信任这个目录”之类的，终端还在，等主人点。
      try { await rpc("agent.start", { name: mine, kind: id, pane_id: pane, args: args(), timeout_ms: 30_000 }); } catch (error) {
        if ((error as { code?: string }).code !== "agent_not_ready") { await shut(); throw new Error(`${name} 没起来：${error instanceof Error ? error.message : error}`); }
      }
    };
    const work = async () => {
      await beforeContinuation?.();
      let target = mine, text = thread ? whole : prompt;
      const before = thread ? await status(thread) : undefined;
      if (requireExistingSession && (!before || !["idle", "done"].includes(before.agent_status)))
        throw new Error("原会话已经关闭或还在忙，没有另开终端");
      const resumed = !!before && thread === mine;
      if (!resumed) rmSync(file, { force: true });
      if (before) { target = thread!; text = prompt; pane = before.pane_id; } else await open();
      alive();
      step({ thread: target });
      const handIn = `\n\n做完以后，把你最后要说的话写进这个文件，写完就停：${file}\n这是交差，只在屏幕上说不算。`;
      let sent = resumed && before!.agent_status === "working" ? 1 : 0, worked = sent > 0, reminded = false, quiet = 0, blocked = 0, look = "";
      for (;; await Bun.sleep(pace)) {
        alive();
        const now = await status(target);
        if (!now) throw new Error(`${name} 的终端关了，没有做完`);
        // 纯终端没有 readSession。herdr 只报忙闲，忙的时候可能正跑着长命令。
        const busy = now.agent_status !== "idle" && now.agent_status !== "done";
        if (busy !== working || (blocked && now.agent_status !== "blocked")) step({ waiting: busy });
        working = busy;
        if (now.agent_status === "blocked") {
          if (++blocked === 3) step({ stuck: `${name} 停下来等人点（授权、信任目录或者在问问题）。主人在电脑上运行 herdr session attach xuanwu 就能进去点，点完它自己接着干` });
          continue;
        }
        blocked = 0;
        if (busy) { worked = true; quiet = 0; continue; }
        if ((sent || resumed) && existsSync(file)) { const said = readFileSync(file, "utf8").trim(); if (said) return step({ said }); }
        quiet++;
        const tell = (words: string) => rpc("agent.prompt", { target, text: clean(words) }).then(() => { sent++; quiet = 0; }, error => { if (error?.code !== "agent_blocked") throw error; });
        if (!sent) {
          // 刚起来画面还在变的时候说话会丢，等它停一停；一直在变的也不多等。
          const seen = await screen(target);
          if (seen === look || quiet > 8) await tell(text + handIn);
          look = seen;
        } else if (!worked && quiet > 8 && sent < 3) await tell(text + handIn); // 那一下没接住
        else if (worked ? quiet > 5 : quiet > 8) {
          if (reminded || !worked) throw new Error(`${name} 停下来了，没有交结果。屏幕上最后是：\n${(await screen(target)).split("\n").filter(line => line.trim()).slice(-15).join("\n").slice(-1500)}`);
          reminded = true;
          await tell(`你停下来了，还没交差。没做完就接着做；做完了就照前面说的交。${handIn}`);
        }
      }
    };
    const done = work().finally(() => stopped && pane ? shut() : undefined);
    return { done, async stop() {
      stopped = true;
      const over = done.then(() => true, () => true);
      if (pane) await shut();
      return await Promise.race([over, Bun.sleep(8000).then(() => false)]) && (await shutting ?? true);
    } };
  } };
}

/** 真的 herdr：跟线上玄武、Claude 用同一个叫 xuanwu 的会话，没开就在后台开起来。 */
export function herdr(): { problem(): string | undefined; /** 刚装上或刚更新，重新认一遍。 */ look(): void; rpc: HerdrRpc } {
  const env: Record<string, string | undefined> = { ...Bun.env, PATH: ownPath(), XUANWU_SEARCH_KEY: undefined };
  const socket = herdrSocket(env);
  let bin: ReturnType<typeof installed>, old = false;
  const run = (...args: string[]) => Bun.spawnSync([bin!, ...args], { env: { ...env, HERDR_SOCKET_PATH: socket }, timeout: 3000, stderr: "ignore" });
  const look = () => { bin = installed("herdr"); old = !!bin && !herdrVersionSupported(herdrVersion(run("--version").stdout.toString())); };
  look();
  const problem = () => !bin ? "它要靠 herdr 开终端，这台电脑上没装 herdr" : old ? "herdr 太旧，要 0.9.5 以上" : undefined;
  return { problem, look, async rpc(method, params) {
    const why = problem() ?? (existsSync(socket) ? undefined : ensureHerdrServer(bin!, socket, herdrSession(env), env, () => run("api", "snapshot").exitCode === 0).reason);
    if (why) throw new Error(why);
    return await herdrRequest(socket, method, params);
  } };
}

/** 做完留着给主人看、接着派用的终端，空了半小时就关。重启前留下的也算。 */
export function sweeper(dir: string, rpc: HerdrRpc, minutes = 30): () => Promise<void> {
  const since = new Map<string, number>();
  return async () => {
    const { agents = [] } = await rpc("agent.list", {});
    for (const { name, pane_id, agent_status } of agents as Array<{ name?: string; pane_id: string; agent_status: string }>) {
      if (!name?.startsWith(prefix(dir))) continue;
      if (agent_status !== "idle" && agent_status !== "done") { since.delete(name); continue; }
      if (!since.has(name)) since.set(name, Date.now());
      else if (Date.now() - since.get(name)! >= minutes * 60_000) { await rpc("pane.close", { pane_id }); since.delete(name); }
    }
  };
}
