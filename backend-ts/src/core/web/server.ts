import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DAY, MINUTE, parseTime, RealClock } from "../clock.ts";
import { Core } from "../core.ts";
import type { Brain } from "../model.ts";
import type { FakeWorld } from "../packages/fakeWorld.ts";
import { type FileRules, filesPackage } from "../packages/files.ts";
import { researchPackage } from "../packages/research.ts";
import { shellPackage } from "../packages/shell.ts";
import { type SearchSettings, sourceOf } from "../packages/web.ts";
import { parseRef, Refused } from "../turn.ts";
import page from "./index.html";
import { labWorld } from "./seed.ts";
import { type State, stateOf } from "./state.ts";

export interface Lab { url: string; core: Core; world?: FakeWorld; stop(): void }
type Body = Record<string, unknown>;

/** 目录下的 settings.json，随时改随时生效。 */
interface Settings { search?: SearchSettings; files?: FileRules }
function settingsOf(dir: string): Settings {
  const file = join(dir, "settings.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Settings : {};
}
/** 用谁来搜。密钥只从环境变量拿，不写进文件。不填就用 Codex 自带的。 */
function searchSettings(dir: string): SearchSettings {
  const saved = settingsOf(dir).search;
  return { provider: saved?.provider, endpoint: saved?.endpoint, apiKey: process.env.XUANWU_SEARCH_KEY };
}

/**
 * 网页：一个进程、一个目录，只听本机。
 * 给了 researcher 就是真用：只接真的能力，没有编的世界，也不能拨钟。没给就是试用，外面的世界全是编的。
 */
export async function startLab(options: { dir: string; port: number; brain: Brain; researcher?: Brain; /** 主人的主目录，测试时换成假的。 */ home?: string; dailyTokenAlert?: number }): Promise<Lab> {
  const { dir } = options;
  mkdirSync(dir, { recursive: true });
  // 拨快过的钟，重启后不能倒回去。
  const clockFile = join(dir, "clock.json");
  const real = options.researcher;
  const home = options.home ?? homedir();
  const clock = new RealClock(!real && existsSync(clockFile) ? (JSON.parse(readFileSync(clockFile, "utf8")) as { skew: number }).skew : 0);
  const lab = real ? undefined : labWorld(dir, clock);

  const pages = new Set<(text: string) => void>();
  /** 网页报告说已经摆到主人眼前的。 */
  const seen = new Set<string>();
  let problem: string | null = null;
  let forwarding: { cancelled: boolean } | undefined;
  let last = "";
  let queued = false;

  const core = new Core({
    dir, clock, brain: options.brain, packages: lab ? lab.world.packages() : [researchPackage({ brain: real!, source: () => sourceOf(searchSettings(dir)) }), await shellPackage({ work: join(dir, "work") }), filesPackage({ home, work: join(dir, "work"), backup: join(dir, "backup"), rules: () => settingsOf(dir).files ?? {} })], dailyTokenAlert: options.dailyTokenAlert,
    entrance: {
      show: item => seen.delete(`${item.kind === "standing" ? "G" : "A"}${item.id}`),
      presence: () => pages.size ? "网页开着" : "没开着网页",
    },
    onModelError: why => { problem = why; halt(); push(); }, // 模型连不上就别再拨，免得几天一晃过去什么都没办
    onChange: () => push(),
  });
  const state = (): State => stateOf(core, { real: !!real, files: real ? { home, rules: settingsOf(dir).files ?? {} } : undefined, skew: clock.skew, forwarding: !!forwarding, problem });
  /** 变了才推，一阵子里的变化合成一次。 */
  function push(): void {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      if (core.dead) return;
      const text = JSON.stringify(state());
      if (text === last) return;
      last = text;
      for (const send of pages) send(`data: ${text}\n\n`);
    }, 20);
  }
  const usedBefore = options.brain.onUsage;
  options.brain.onUsage = used => { if (used.output) problem = null; usedBefore?.(used); };
  if (real && real !== options.brain) real.onUsage = used => usedBefore?.(used);

  /** 往后拨，路上该响的一样一样响。正在倒数的按真时间数完，主人开口或按停就不再拨。 */
  async function forward(ms: number, stopWhenNews: boolean): Promise<void> {
    const run = forwarding = { cancelled: false };
    const target = clock.skew + ms;
    const news = () => JSON.stringify([core.store.get("select max(id) n from conversation where held=0"), core.gate.open().length]);
    const before = news();
    push();
    try {
      let unseen = 0;
      while (!run.cancelled && !core.dead) {
        await core.idle();
        if (run.cancelled || core.dead) return;
        const now = clock.now();
        if (clock.skew >= target || (stopWhenNews && news() !== before)) return;
        const counting = core.gate.open().filter(row => row.state === "counting" && !row.held);
        const waitForPage = counting.some(row => !row.shown_at) && pages.size > 0 && unseen++ < 15;
        if (waitForPage || counting.some(row => row.shown_at && row.due_at !== null && row.due_at > now)) { await Bun.sleep(100); continue; }
        clock.forward(Math.min(target - clock.skew, Math.max(core.nextAt() - now, 1)));
        writeFileSync(clockFile, JSON.stringify({ skew: clock.skew }));
        core.tick();
      }
    } finally {
      if (forwarding === run) forwarding = undefined;
      push();
    }
  }
  function halt(): void { if (forwarding) forwarding.cancelled = true; }

  const text = (body: Body, key: string, max = 8000): string => {
    const value = body[key];
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new Refused(`${key} 没写对`);
    return value.trim();
  };
  const idOf = (body: Body, ...kinds: string[]) => {
    const ref = parseRef(text(body, "ref"));
    if (!ref || !kinds.includes(ref.kind)) throw new Refused("看不懂这个编号");
    return ref.id;
  };

  /** 主人在网页上能做的事。按钮都直接绑定那一件，不经过模型。 */
  const doors: Record<string, (body: Body) => unknown> = {
    say: body => { halt(); core.ownerSays(text(body, "text"), "网页", typeof body.key === "string" ? `web:${body.key}` : undefined); },
    shown: body => { for (const ref of Array.isArray(body.refs) ? body.refs.slice(0, 100) : []) if (typeof ref === "string") seen.add(ref); core.tick(); },
    card: body => { const id = idOf(body, "A", "G"); if (!(body.ok === true ? core.gate.approve(id) : core.gate.decline(id))) throw new Refused("这张卡已经不在了"); },
    cancel: body => { halt(); core.record("system", core.gate.cancel(idOf(body, "A"), "主人点了取消"), "网页"); core.changed(); },
    stop: async body => { halt(); return { text: await core.pressStop(body.ref === "all" ? "all" : text(body, "ref")) }; },
    grant: body => {
      if (body.state !== "on" && body.state !== "paused" && body.state !== "off") throw new Refused("只能恢复、暂停、关掉");
      core.record("system", core.gate.setGrant(idOf(body, "G"), body.state, undefined), "网页");
      core.changed();
    },
    /** 带 text 是改，不带是删。 */
    memory: body => {
      const ref = text(body, "ref", 20);
      if (body.text === undefined) core.memory.drop(ref, true); else core.memory.edit(ref, text(body, "text", 500));
      core.changed();
    },
    habits: body => { core.memory.setHabits(text(body, "text")); core.changed(); },
    /** 不让看的和单独放行的，整个换成新的。 */
    files: body => {
      const paths = (key: string) => {
        const list = body[key];
        if (!Array.isArray(list) || list.length > 200 || !list.every(item => typeof item === "string" && /^[~/]/.test(item) && item.length < 1000)) throw new Refused("路径要用 ~ 或 / 开头");
        return [...new Set(list.map((item: string) => item.trim().replace(/(.)\/+$/, "$1")))];
      };
      writeFileSync(join(dir, "settings.json"), JSON.stringify({ ...settingsOf(dir), files: { block: paths("block"), allow: paths("allow") } }, null, 1));
      core.journal.add("did", { text: "主人改了哪些文件能看" });
      core.changed();
    },
    skill: body => { if (!core.skills.remove(text(body, "name", 40))) throw new Refused("没有这个技能"); core.changed(); },
    forward: body => {
      if (!lab) throw new Refused("真用的时候不能拨钟");
      if (forwarding) throw new Refused("正在拨");
      const minutes = Number(body.minutes);
      if (body.to !== "next" && !(minutes >= 1 && minutes <= 31 * 24 * 60)) throw new Refused("一次最多拨 31 天");
      void forward(body.to === "next" ? 7 * DAY : minutes * MINUTE, body.to === "next").catch(error => { problem = String(error); push(); });
    },
    world: body => {
      if (!lab) throw new Refused("真用的时候没有模拟的外面");
      const { world, save } = lab;
      if (body.kind === "message") {
        const name = text(body, "name", 20);
        if (["主人", "闹钟", "巡视", "玄武"].includes(name)) throw new Refused("别人不能用这个名字");
        world.message(name, "工作单聊", text(body, "text"), body.ai === true ? "ai" : "other");
      } else if (body.kind === "calendar") {
        const [from, to] = [text(body, "from"), text(body, "to")];
        if (parseTime(from) === undefined || parseTime(to) === undefined || to <= from) throw new Refused("时间没写对");
        world.addCalendar({ id: crypto.randomUUID(), from: from.replace(" ", "T"), to: to.replace(" ", "T"), title: text(body, "text", 200) });
        save();
      } else if (body.kind === "job") {
        const job = world.jobs.get(text(body, "ref"));
        if (!job) throw new Refused("这个活已经不在跑了");
        job.finish(body.ok === true, text(body, "text"));
        world.jobs.delete(text(body, "ref"));
      } else throw new Refused("没有这种事");
    },
  };

  const server = Bun.serve({
    hostname: "127.0.0.1", port: options.port, development: false,
    routes: { "/": page },
    async fetch(request, server) {
      const url = new URL(request.url);
      const host = request.headers.get("host") ?? "";
      const origin = request.headers.get("origin");
      // 只认本机自己的页面。别的网站借浏览器发来的、换了主机名绕进来的都不收。
      if (![`127.0.0.1:${server.port}`, `localhost:${server.port}`].includes(host) || (origin && origin !== `http://${host}`)) return new Response("不收", { status: 403 });
      if (request.method === "GET" && url.pathname === "/api/state") return Response.json(state());
      // 全部记录，一行一条，带上是谁的哪封信引起的。
      if (request.method === "GET" && url.pathname === "/api/trace") {
        const rows = core.store.all("select j.*, (select text from journal t where t.kind='turn' and t.turn=j.turn) cause from journal j order by j.id");
        return new Response(rows.map(row => JSON.stringify(row)).join("\n"), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": "attachment; filename=xuanwu-trace.jsonl", "cache-control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/events") {
        server.timeout(request, 0);
        return events(request.signal);
      }
      const name = url.pathname.startsWith("/api/") ? url.pathname.slice(5) : "";
      if (request.method !== "POST" || !Object.hasOwn(doors, name)) return new Response("没有这个地址", { status: 404 });
      if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response("只收 JSON", { status: 415 });
      try {
        const body: unknown = await request.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refused("内容没写对");
        return Response.json(await doors[name](body as Body) ?? {});
      } catch (error) {
        if (error instanceof Refused || error instanceof SyntaxError) return Response.json({ error: error.message }, { status: 409 });
        console.error("[core] 网页请求出错", error);
        return Response.json({ error: "出错了，看一下终端里的日志" }, { status: 500 });
      }
    },
  });

  function events(signal: AbortSignal): Response {
    let send: (text: string) => void = () => undefined;
    let beat: ReturnType<typeof setInterval>;
    const close = () => { pages.delete(send); clearInterval(beat); };
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        const encoder = new TextEncoder();
        send = text => { try { stream.enqueue(encoder.encode(text)); } catch { close(); } };
        pages.add(send);
        beat = setInterval(() => send(": 在\n\n"), 15_000);
        signal.addEventListener("abort", close);
        send(`data: ${JSON.stringify(state())}\n\n`);
      },
      cancel: close,
    }), { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
  }

  const timer = setInterval(() => core.tick(), 500);
  core.tick();
  return {
    url: `http://127.0.0.1:${server.port}`, core, world: lab?.world,
    stop() { clearInterval(timer); halt(); core.close(); void server.stop(true); },
  };
}
