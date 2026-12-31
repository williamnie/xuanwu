import { ownerError } from "../ownerError.ts";
import { modelFailure } from "../modelFailure.ts";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { requireNormalStartup } from "../recovery/barrier.ts";
import { lockHome } from "../backup/archive.ts";
import { DailyBackup, hiddenCopies } from "../backup/daily.ts";
import { Visibility } from "../app/visibility.ts";
import { Door } from "../app/door.ts";
import { type PushSettings, Pusher } from "../app/push.ts";
import { carries, Devices } from "../app/devices.ts";
import { fromOutside, keepKey, OUTSIDE } from "../app/outside.ts";
import { dayKey, DAY, MINUTE, RealClock } from "../clock.ts";
import { MAX_FILE } from "../attachments.ts";
import { Core } from "../core.ts";
import type { Brain, Used } from "../model.ts";
import { agentPackage } from "../packages/agent.ts";
import { installPackage } from "../packages/install.ts";
import { Mcp } from "../packages/mcp.ts";
import { openHands } from "../packages/node/hands.ts";
import { Skills } from "../skills.ts";
import type { Level, Package } from "../package.ts";
import { forget, remotePackage, type Site } from "../packages/remote/remote.ts";
import { attentionModel } from "../packages/remote/attentionModel.ts";
import { dailyPackage } from "../packages/daily/daily.ts";
import { issuesPackage } from "../packages/issues/issues.ts";
import { HERE, Nodes } from "../packages/node/nodes.ts";
import { Projects } from "../packages/projects/book.ts";
import { shorten } from "../packages/projects/repos.ts";
import { mentioned, projectsPackage } from "../packages/projects/projects.ts";
import type { FakeWorld } from "../packages/fakeWorld.ts";
import { type ChatSettings, chatPackage } from "../packages/chat.ts";
import { type Coder, MOST } from "../packages/code.ts";
import { openCoders } from "../packages/coders.ts";
import { researchPackage } from "../packages/research.ts";
import { openSearch } from "./search.ts";
import { veil } from "../packages/open.ts";
import { eventStream } from "../sse.ts";
import { Asks, NeedsCode } from "./asks.ts";
import { Browsers, cookieOf } from "./browsers.ts";
import { modelSorter } from "../packages/sorter.ts";
import { parseRef, Refused } from "../turn.ts";
import { packaged } from "../release.ts";
import page from "./index.html";
import { type ModelDefaults, openModels } from "./models.ts";
import { inheritedDing, preferences, type Settings, settingsOf } from "./preferences.ts";
import { labWorld, outside } from "./seed.ts";
import { historyOf } from "./history.ts";
import { usageOf } from "./usage.ts";
import { Setup } from "./setup.ts";
import { realSetup } from "./setupReal.ts";
import { type State, stateOf } from "./state.ts";
import { readSubjects, subjectGET, writeSubject } from "../subjectRoutes.ts";
import { statusWatchPackage } from "../followup/statusWatch.ts";
export interface Lab { url: string; /** 手机和桌宠进来的门，没配过设备就没有。 */ doorUrl(): string | undefined; core: Core; world?: FakeWorld; projects: Projects; stop(): Promise<void> }
const WEB = "网页", HOUR = 60 * MINUTE;
type Body = Record<string, unknown>;
/** 能插能拔的一个。make 是接上时现做，save 是记进设置里的样子。 */
interface Plug { state?(): string; name: string; about: string; on(): boolean; make(): Package; save(on: boolean): Partial<Settings>; /** 接上之前还差主人填什么。 */ asks?(): string | null; before?(body: Body, signal: AbortSignal): Promise<void>; after?(): void }
/** 从启动参数和设置里选模型，或像考题那样直接接上给定的模型。 */
type LabModels = { models: ModelDefaults; real: boolean }
  | { models?: never; brain: Brain; researcher?: Brain; /** 别人的来信先由它分。不给就全部直接叫醒 agent。 */ sorter?: Brain };
/**
 * 网页：一个进程、一个目录，只听本机。
 * 给了 researcher 就是真用：只接真的能力，没有编的世界，也不能拨钟。没给就是试用，外面的世界全是编的。
 */
export async function startLab(options: LabModels & { /** 数据目录以外，也不让命令看到的凭据文件。 */ secrets?: string[]; dir: string; port: number; /** 手机和桌宠的门开在哪个口。 */ doorPort?: number; /** 主人的主目录，测试时换成假的。 */ home?: string; /** 考题里换成假的安装和登录。 */ setup?: typeof realSetup; /** 这台上的老玄武：它的库，和问它还开没开着的地址。 */ old?: { db: string; url: string }; /** 问得到主人自己的会话的电脑，测试用。 */ sites?(): Site[]; /** 隔离试用的假执行器。 */ review?: import("../packages/delivery/reviewTypes.ts").ReviewTransport; /** 手机的锁屏提醒，不给就不提。 */ push?: PushSettings; dailyUsdAlert?: number; /** 能 @ 谁，测试时换成假的。 */ agents?: () => Pick<Coder, "id" | "name" | "problem" | "models">[] }): Promise<Lab> {
  const real = options.models ? options.real : !!options.researcher;
  mkdirSync(dirname(options.dir), { recursive: true });
  const guard = real ? lockHome({ dir: options.dir, home: options.home ?? homedir() }) : undefined;
  try {
    requireNormalStartup(options.dir);
    const lab = await serve(options);
    const stop = lab.stop;
    lab.stop = async () => { try { await stop(); } finally { guard?.close(); } };
    return lab;
  } catch (error) { guard?.close(); throw error; }
}
async function serve(options: Parameters<typeof startLab>[0]): Promise<Lab> {
  const { dir } = options;
  mkdirSync(dir, { recursive: true });
  const { keep, guide, autoSpeak, language } = preferences(dir, !!options.models);
  // 拨快过的钟，重启后不能倒回去。
  const clockFile = join(dir, "clock.json");
  const saved = settingsOf(dir), human = (text: string): string => ownerError(core.language, text);
  const readSearch = () => settingsOf(dir).search;
  const brains = options.models ? await openModels(dir, options.models, saved.models, options.real, readSearch, human) : options;
  const source = brains.models?.source ?? openSearch(readSearch).source;
  const real = !!brains.researcher;
  const researcher = () => brains.researcher!;
  const home = realpathSync(options.home ?? homedir());
  const clock = new RealClock(!real && existsSync(clockFile) ? (JSON.parse(readFileSync(clockFile, "utf8")) as { skew: number }).skew : 0);
  const lab = real ? undefined : labWorld(dir, clock);
  const devices = new Devices(dir, clock);
  const browsers = new Browsers(dir);
  const pages = new Map<(text: string) => void, { close: () => void; browser?: string }>();
  /** 哪一件已经摆到主人眼前，在哪个入口。 */
  const visibility = new Visibility(id => core.gate.row(id), () => clock.skew);
  const used = new Map<string, number>();
  let problem: (() => string) | null = null;
  let forwarding: { cancelled: boolean } | undefined;
  let last = "";
  let queued = false;
  // 玄武跑的命令看不到它自己的凭据：不然读得到、改得了，还能自己给自己出一个进网页的码。
  const backup = real ? new DailyBackup({ dir, home }, push) : undefined;
  const gmail = join(home, ".config/xuanwu-gmail");
  const cover = real ? await veil(dir, ["work", "skills"], [gmail + "/", ...(options.secrets ?? []), ...hiddenCopies({ dir, home })]) : undefined;
  const accounts = brains.models?.view();
  const guard = real && !cover && (accounts?.chatgpt.status === "checking" || accounts?.keys.some(one => one.hasKey) || accounts?.search.saved.length || Object.values(accounts?.voice ?? {}).some(one => one?.hasKey) ||
    settingsOf(dir).chats?.gmail?.on || ["client.json", "token.json"].some(file => existsSync(join(gmail, file)))) ? ["/usr/bin/false"] : cover;
  if (real && !cover) console.error("[core] 这台电脑藏不住凭据，请检查命令隔离");
  const coders = real ? await openCoders({ dir: join(dir, "code"), settings: () => settingsOf(dir).code ?? {} }) : undefined;
  const inherited: Record<string, Partial<ChatSettings>> = real ? { dingtalk: inheritedDing(options.old) } : {};
  const chatSettings = (id: string): ChatSettings => {
    const base = inherited[id] ?? {}, own = settingsOf(dir).chats?.[id];
    return { ...base, ...own, set: { ...base.set, ...own?.set } };
  };
  const chat = (id: string, name: string, about: string): Plug => ({
    name, about, on: () => !!settingsOf(dir).chats?.[id]?.on,
    make: () => chatPackage({ plugin: id, name, dir: join(dir, "chats"), work: join(dir, "work"), home, clock, settings: { ...chatSettings(id), on: true } }),
    save: on => ({ chats: { ...settingsOf(dir).chats, [id]: { ...chatSettings(id), on } } }),
    state: () => core.packages.find(pack => pack.id === id)?.now?.().rows[0] ?? "",
  });
  let dingOff = 0;
  // 动手的本事，这台一份，别的电脑各一份。
  const rules = () => settingsOf(dir).files ?? {}, spent = (used: Used) => usedBefore?.(used);
  const most = (machine: string) => settingsOf(dir).parallel?.[machine] ?? MOST;
  const projects: Projects = new Projects(join(dir, "plugins/projects"), { now: () => clock.now(), here: HERE, reserved: () => (nodes?.kindsOf() ?? options.agents?.() ?? []).flatMap(one => [one.id, one.name]), look: () => nodes?.survey(true) });
  /** 拔掉了就当没有。 */
  const known = () => plugged("projects") ? projects : undefined;
  const nodes: Nodes | undefined = coders ? new Nodes({ dir, devices, rules, used: spent, changed: () => push(), projects: known, most, hands: await openHands({ most: () => most(HERE), veil: guard, dir, home, rules, now: () => clock.now(), coders: coders.list, speakers: coders.speakers, onUsage: spent }) }) : undefined;
  const sites = options.sites ?? (nodes && (() => nodes.sites()));
  const plugs: Record<string, Plug> = {
    projects: {
      name: "项目", about: "你在哪几台电脑上有哪些项目，自动登记。说名字就能派活，输入框里能 @；默认在哪做、用谁做由你定", on: () => settingsOf(dir).plugins?.projects?.on !== false,
      make: () => projectsPackage({ book: projects, checkFolder: nodes && ((machine, folder) => nodes.projectFolder(machine, folder)), now: () => clock.now(), survey: () => nodes?.survey(), machines: () => nodes?.machines() ?? [{ name: HERE, online: true }], agents: () => nodes?.kindsOf() ?? options.agents?.() ?? [], most, setMost: (machine, count) => keep({ parallel: { ...settingsOf(dir).parallel, [machine]: count } }) }),
      save: on => ({ plugins: { ...settingsOf(dir).plugins, projects: { on } } }),
    },
    issues: {
      name: "issue 看板", about: "把要做的事排成队，一个一个派给 Codex、Claude，做完验过才算。Codex、Claude 也能往里提，你说做才开始", on: () => settingsOf(dir).plugins?.issues?.on !== false,
      make: () => issuesPackage({ dir: join(dir, "plugins/issues"), here: HERE, brain: () => brains.brain, attachments: () => core.attachments, now: () => clock.now(), home: name => nodes ? nodes.homeOf(name) : home, own: (name, project) => nodes?.own(name, project), projects: known, most, ...(nodes ? { room: (machine: string) => nodes.room(machine), steps: (job: string) => nodes.steps(job) } : {}) }),
      save: on => ({ plugins: { ...settingsOf(dir).plugins, issues: { on } } }),
    },
    ...(brains.sorter || brains.researcher ? { diary: {
      name: "日报", about: "每晚按项目记下你和玄武做的事。只把会话开头的要求和最后的答复交给帮手整理，先盖住密钥", on: () => settingsOf(dir).plugins?.diary?.on !== false,
      make: () => dailyPackage({ dir: join(dir, "plugins/daily"), now: () => clock.now(), core: () => core, brain: () => brains.sorter ?? researcher(), projects: known, home: name => nodes ? nodes.homeOf(name) : home, sites: sites ?? (() => []) }),
      save: on => ({ plugins: { ...settingsOf(dir).plugins, diary: { on } } }),
    } satisfies Plug } : {}),
    ...(sites ? { remote: {
      name: "遥控", about: "你自己开的 Codex、Claude、Antigravity 停下来，手机和桌宠告诉你一声，还能直接回它一句", on: () => settingsOf(dir).plugins?.remote?.on !== false,
      make: () => remotePackage({ dir: join(dir, "plugins/remote"), judge: brains.sorter || brains.researcher ? attentionModel(() => brains.sorter ?? researcher()) : undefined, attachments: () => core.attachments, now: () => clock.now(), sites, projects: () => known()?.list() ?? [], home: name => name === HERE ? home : nodes?.homeOf(name), project: (name, path) => known()?.at(name, shorten(path, name === HERE ? home : nodes?.homeOf(name)))?.id }),
      save: on => ({ plugins: { ...settingsOf(dir).plugins, remote: { on } } }), after: () => forget(join(dir, "plugins/remote")),
    } satisfies Plug } : {}),
    ...(real ? {
      gmail: chat("gmail", "Gmail", "每两分钟收一次邮件，广告和通知只存着。可以搜信、看往来、按需取附件，回信逐封给你过目。打开后按提示用 Google 账号登录"),
      "feishu-user": chat("feishu-user", "飞书", "用 lark-cli 登录的本人账号，每分钟查一次消息。私聊和群里 @ 你的消息先分拣，其他群消息留作上下文。回复先给你看。只支持文字，不支持引用回复、图片和文件"),
      dingtalk: {
        ...chat("dingtalk", "钉钉", "有人找你它会先看，要回的先给你过目"),
        asks: () => chatSettings("dingtalk").set.DWS_SELF_ID ? null : "你自己的 openDingTalkId，用来认出哪句是你说的",
        after: () => { dingOff = Date.now(); },
        before: async (body, signal) => {
          const settings = chatSettings("dingtalk"), self = body.self === undefined ? undefined : text(body, "self", 200);
          if (self) settings.set.DWS_SELF_ID = self;
          if (!settings.set.DWS_SELF_ID) throw new Refused("先填你自己的 openDingTalkId，不然分不清哪句是你说的");
          if (self) await nod(() => core.t("接上钉钉，以后把这个号说的话当成你说的：{0}", self), body, signal);
          // 同一个号两边一起收，会各收一半，还会重复回。
          if (options.old && await fetch(options.old.url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) throw new Refused("这台上的老玄武还开着，先停掉它，再打开这里的钉钉");
          if (Date.now() - dingOff < 30_000) throw new Refused("刚关掉，它还在跟钉钉断开，过半分钟再开");
          if (self) keep({ chats: { ...settingsOf(dir).chats, dingtalk: { ...settings, on: false } } });
        },
      } satisfies Plug,
    } : {}),
  };
  const plugged = (id: string) => core.packages.some(pack => pack.id === id);
  const setup = (options.setup || coders) && new Setup((options.setup ?? realSetup)({ changed: () => push(), refresh: async () => { await coders?.refresh(); }, self: id => id === "dingtalk" ? String(chatSettings(id).set.DWS_SELF_ID ?? "") : "" }));
  let port = options.port;
  const mcp = real ? new Mcp({ veil: guard, dir, work: join(dir, "work"), core: () => core, redirect: () => `http://127.0.0.1:${port}/oauth/mcp` }) : undefined;
  const core: Core = new Core({
    dir, clock, review: options.review ?? nodes, changes: nodes, takeoverDevice: id => devices.all().some(one => one.id === id && one.kind !== "node" && one.firstAt !== undefined), effects: nodes?.effectOptions((id): import("../packages/delivery/effectTypes.ts").EffectSource | undefined => core.changes?.effectSource(id)), language: saved.language, followBrowser: saved.followBrowser, get timeZone() { return settingsOf(dir).timeZone; }, get brain() { return brains.brain; },
    packages: [...(lab ? lab.world.packages() : [
      researchPackage({ brain: researcher, source, missing: (job, reason) => {
        if (!core.dead && core.jobs.row(Number(job.slice(1))).by_owner) core.record("system", human(reason), "程序");
      } }),
      agentPackage({ brain: researcher, core: () => core, web: source }), statusWatchPackage({ profiles: () => settingsOf(dir).statusWatch ?? [], now: () => clock.now() }),
      ...nodes!.packages(), mcp!.package(), installPackage({ skills: new Skills(join(dir, "skills")) }),
    ]), ...Object.values(plugs).filter(one => one.on()).map(one => one.make())],
    get dailyUsdAlert() { return settingsOf(dir).dailyUsdAlert ?? options.dailyUsdAlert; }, sorter: brains.sorter && modelSorter(() => brains.sorter!),
    entrance: {
      show: item => visibility.take(item, spokeIn),
      presence: (): string => [{ name: WEB, on: pages.size > 0 }, ...devices.all().filter(device => device.kind !== "node").map(device => ({ name: device.name, on: door.online(device) }))].map(({ name, on }) => `${name}${on ? "开着" : "没连着"}${ago(used.get(name))}`).join("；"),
    },
    onModelError: (why) => { problem = () => modelFailure(why, true, core.language).text; halt(); push(); }, // 模型连不上就别再拨，免得几天一晃过去什么都没办
    onChange: () => push(),
  });
  for (const row of core.store.all<{ channel: string; at: number }>("select channel, max(at) at from conversation where how='owner' group by channel")) used.set(row.channel, row.at);
  const useNow = (name: string) => { used.set(name, clock.now()); };
  const ago = (at?: number) => {
    if (at === undefined) return "，还没用过";
    const past = clock.now() - at;
    return past < 3 * MINUTE ? "，刚用过" : `，${past < HOUR ? `${Math.floor(past / MINUTE)} 分钟` : past < DAY ? `${Math.floor(past / HOUR)} 小时` : `${Math.floor(past / DAY)} 天`}前用过`;
  };
  /** 主人最近一句话是在哪个入口说的。那台设备撤掉了就不算。 */
  function spokeIn(): string | undefined {
    const where = core.store.get<{ channel: string }>("select channel from conversation where how='owner' order by id desc limit 1")?.channel;
    return where && (where === WEB || devices.all().some(device => device.name === where)) ? where : undefined;
  }
  /** 配好的桌宠和手机。真用时只有它们点得了同意。 */
  const approvers = () => devices.all().filter(device => device.kind !== "node" && device.firstAt !== undefined).map(device => device.name);
  const asks = new Asks({ now: () => clock.now(), changed: () => core.changed() });
  /** 网页上放权之前：等主人在桌宠或手机上点；带着终端里拿的一次性码也行。 */
  async function nod(words: () => string, body: Body, signal: AbortSignal): Promise<void> {
    if (!real) return;
    if (body.code !== undefined) return browsers.spend(text(body, "code", 100));
    if (!approvers().length) throw new NeedsCode("还没有配好的桌宠或手机，没地方点同意，先用一次性的码");
    await asks.wait(words, signal);
  }
  /** 主人按的按钮，记下是在哪个入口按的。 */
  const press = {
    card(ref: string, ok: boolean, from: string): void {
      if (real && ok && from === WEB) throw new Refused("网页上点不了同意，要在桌宠或手机上点");
      if (asks.answer(ref, ok)) { core.journal.add("did", { text: `主人在${from}上点了${ok ? "同意" : "不做"} ${ref}` }); return; }
      const id = parseRef(ref)?.id;
      if (id === undefined || !(ok ? core.gate.approve(id) : core.gate.decline(id))) throw new Refused("这张卡已经不在了");
      core.journal.add("did", { text: `主人在${from}上点了${ok ? "同意" : "不做"} ${ref}` });
    },
    cancel(ref: string, from: string): void {
      halt();
      core.record("system", core.gate.cancel(parseRef(ref)!.id, "主人点了取消"), from);
      core.journal.add("did", { text: `主人在${from}上取消了 ${ref}` });
      core.changed();
    },
    stop(ref: string): Promise<string> { halt(); return core.pressStop(ref); },
  };
  /** 输入框里能 @ 谁。网页、手机、桌宠问的是同一份。 */
  const agents = () => ({ agents: options.agents ? options.agents().map(({ id, name, problem }) => ({ id, name, problem: problem?.() ?? null })) : nodes?.agents() ?? [], projects: mentioned(known()) });
  const door: Door = new Door({ core, devices, nodes, agents, autoSpeak, voice: brains.models?.voice, port: options.doorPort ?? 0, sender: options.push?.sender, skew: () => clock.skew, asks: () => asks.all(), used: useNow, seen: visibility.report.bind(visibility), press, changed: () => push() });
  const pusher = new Pusher({ core, devices, settings: options.push, online: device => door.watching(device),
    // 桌宠三分钟没人动键鼠会自己断开；网页看他多久前动过手。
    asks: () => asks.all().map(ask => ask.ref), plugged: () => core.packages.flatMap(pack => pack.phone?.cards(at => new Date(at).toISOString()) ?? []).map(card => ({ id: card.id, at: card.updated_at })),
    here: tap => !(real && tap) && clock.now() - (used.get(WEB) ?? 0) < 3 * MINUTE || devices.all().some(device => device.kind === "pet" && door.online(device)) });
  const state = (): State => stateOf(core, { real, onboarding: guide.step, setup: setup?.view(), backup: backup?.status, models: brains.models?.view(), approvers: real ? approvers() : undefined, asks: asks.all(), browsers: browsers.all(), bare: !!real && !cover, mcp: mcp?.view(), files: real ? { home, rules: settingsOf(dir).files ?? {} } : undefined, skew: clock.skew, forwarding: !!forwarding, problem: problem?.() ?? (door.problem ? human(door.problem) : null), spokeIn: spokeIn() ?? null,
    plugins: Object.entries(plugs).map(([id, one]) => ({ id, name: one.name, about: one.about, on: plugged(id), asks: one.asks?.() ?? null, state: one.state?.() ?? "" })),
    pages: core.packages.flatMap(({ id, page }) => page ? [{ id, name: page.name, view: page.view() }] : []), devices: devices.all().map(device => ({ id: device.id, name: device.name, kind: device.kind, online: door.online(device), waiting: device.firstAt === undefined, usedAt: used.get(device.name) ?? null, push: !!options.push && !!device.push })) });
  /** 变了才推，一阵子里的变化合成一次。 */
  function push(): void {
    if (queued) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      if (core.dead) return;
      door.push();
      pusher.check();
      const text = JSON.stringify(state());
      if (text === last) return;
      last = text;
      for (const send of pages.keys()) send(`data: ${text}\n\n`);
    }, 20);
  }
  const usedBefore = brains.brain.onUsage;
  brains.brain.onUsage = used => { if (used.output) problem = null; usedBefore?.(used); };
  for (const helper of new Set([brains.researcher, brains.sorter])) if (helper && helper !== brains.brain) helper.onUsage = used => usedBefore?.(used);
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
  const privateActions: Record<string, string> = { onboarding: "没能保存进度", search: "搜索没改成", voice: "语音没改成", "api-keys": "密钥没改成", chatgpt: "登录请求没办成" };
  const service = (name: "search" | "voice") => async (body: Body, signal: AbortSignal) => {
    if (!brains.models) throw new Refused(name === "search" ? "这里不能改搜索。" : "这里不能改语音。");
    if (real && !cover && body.apiKey) throw new Refused("这台电脑藏不住密钥，请先修好命令隔离。");
    if (name === "search") await brains.models.search(body, signal, keep);
    else await brains.models.voice.save(body, signal);
    core.changed();
  };
  /** 主人在网页上能做的事。按钮都直接绑定那一件，不经过模型。 */
  const doors: Record<string, (body: Body, signal: AbortSignal) => unknown> = {
    language: body => language(core, body),
    onboarding: async (body, signal) => {
      if (guide.turn(body)) return core.changed();
      const step = guide.check(body.step);
      if (step === "models") {
        if (real && !cover && body.key) throw new Refused("这台电脑藏不住密钥，请先修好命令隔离。");
        await brains.models!.connect(body, signal, change => {
          guide.check("models");
          keep(change);
        }, spent);
      } else guide.advance(step);
      core.changed();
    },
    search: service("search"), voice: service("voice"),
    setup: body => {
      if (!setup) throw new Refused("试用时不装东西，也不登录。");
      if (body.act === "sign" && plugged(String(body.id))) throw new Refused("已经接上了，要换号先断开");
      return setup.press(body);
    },
    "api-keys": async (body, signal) => {
      if (!brains.models) throw new Refused("这里不能改密钥。");
      if (real && !cover && body.act === "save") throw new Refused("这台电脑藏不住密钥，请先修好命令隔离。");
      await brains.models.apiKeys(body, signal, spent);
      core.changed();
    },
    chatgpt: body => {
      if (!brains.models) throw new Refused("这里不能改登录。");
      if (real && !cover && body.act === "login") throw new Refused("这台电脑藏不住登录信息，请先修好命令隔离。");
      return brains.models.chatgpt(body);
    },
    models: async (body, signal) => {
      if (!brains.models) throw new Refused("这里不能换模型");
      await brains.models.save(body, signal, keep, spent);
      core.changed();
    },
    say: body => {
      halt(); useNow(WEB);
      const files = core.attachments.pick(body.files);
      core.ownerSays(files.length && body.text === "" ? "" : text(body, "text"), WEB, typeof body.key === "string" ? `web:${body.key}` : undefined, undefined, files);
    },
    shown: body => { for (const ref of Array.isArray(body.refs) ? body.refs.slice(0, 100) : []) if (typeof ref === "string") visibility.report(ref, WEB); core.tick(); },
    card: body => { useNow(WEB); press.card(`${text(body, "ref", 20)}`, body.ok === true, WEB); },
    cancel: body => { useNow(WEB); press.cancel(`A${idOf(body, "A")}`, WEB); },
    stop: async body => { useNow(WEB); return { text: await press.stop(body.ref === "all" ? "all" : text(body, "ref")) }; },
    grant: async (body, signal) => {
      if (body.state !== "on" && body.state !== "paused" && body.state !== "off") throw new Refused("只能恢复、暂停、关掉");
      const row = core.gate.row(idOf(body, "G"));
      if (row && (row.kind === "ban" ? body.state === "off" : body.state === "on")) await nod(() => core.t("{0}：{1}", core.t(row.kind === "ban" ? "解除禁止" : "恢复授权"), core.gate.describeGrant(row, core.t)), body, signal);
      core.record("system", core.gate.setGrant(idOf(body, "G"), body.state, undefined), "网页");
      core.changed();
    },
    /** 带 text 是改，不带是删。 */
    memory: body => {
      const ref = text(body, "ref", 20);
      if (body.text === undefined) core.memory.drop(ref, true); else core.memory.edit(ref, text(body, "text", 500));
      core.changed();
    },
    "daily-alert": body => {
      if (typeof body.usd !== "number" || !Number.isFinite(body.usd) || body.usd <= 0) throw new Refused("请填大于零的美元数");
      keep({ dailyUsdAlert: body.usd });
      core.changed();
    },
    habits: body => { core.memory.setHabits(text(body, "text")); core.changed(); },
    /** 什么该叫我。可以清空。 */
    care: body => { if (typeof body.text !== "string" || body.text.length > 4000) throw new Refused("最多写 4000 个字"); core.memory.setCare(body.text); core.changed(); },
    /** 没叫醒它的一封，改成叫醒。 */
    wake: body => { core.sorting.wake(Number(body.id)); core.journal.add("did", { text: `主人让它看来信 #${Number(body.id)}` }); },
    /** 不让看的和单独放行的，整个换成新的。 */
    files: async (body, signal) => {
      const paths = (key: string) => {
        const list = body[key];
        if (!Array.isArray(list) || list.length > 200 || !list.every(item => typeof item === "string" && /^[~/]/.test(item) && item.length < 1000)) throw new Refused("路径要用 ~ 或 / 开头");
        return [...new Set(list.map((item: string) => item.trim().replace(/(.)\/+$/, "$1")))];
      };
      const next = { block: paths("block"), allow: paths("allow") }, old = settingsOf(dir).files ?? {};
      const looser = [...next.allow.filter(path => !old.allow?.includes(path)).map(path => () => core.t("放行 {0}", path)), ...(old.block ?? []).filter(path => !next.block.includes(path)).map(path => () => core.t("不再拦 {0}", path))];
      if (looser.length) await nod(() => core.t("让玄武能看：{0}", looser.map(line => line()).join(core.t("；"))), body, signal);
      keep({ files: next });
      core.journal.add("did", { text: "主人改了哪些文件能看" });
      core.changed();
    },
    /** 接上或拔掉一个插件，马上生效。 */
    plug: async (body, signal) => {
      const id = text(body, "id", 40), one = Object.hasOwn(plugs, id) ? plugs[id] : undefined, on = body.on === true;
      if (!one) throw new Refused("没有这个插件");
      if (on === plugged(id)) return;
      if (on) {
        if (id === "gmail" && !guard) throw new Refused("这台电脑藏不住 Gmail 登录信息，请先修好命令隔离。");
        await one.before?.(body, signal);
        if (plugged(id)) return;
        core.plug(one.make());
      } else { core.pull(id); one.after?.(); }
      keep(one.save(on));
      core.journal.add("did", { text: `主人${on ? "接上了" : "拔掉了"}${one.name}` });
      core.changed();
    },
    /** 在插件自己那一页上做的，算主人亲手做的。 */
    page: async body => {
      halt(); useNow(WEB);
      const page = core.packages.find(pack => pack.id === body.id)?.page;
      if (!page) throw new Refused("没有这一页，插件可能刚拔掉");
      const { id: _id, ...rest } = body;
      const result = await page.press(rest);
      core.changed();
      return result;
    },
    /** 不带 act 是删，旧的有留底。 */
    skill: async body => {
      const name = text(body, "name", 64);
      if (body.act === "on" || body.act === "off") core.skills.setOn(name, body.act === "on");
      else if (body.act === "update") {
        const { from } = core.skills.about(name), action = core.actions.get("install_skill");
        if (!from || !action) throw new Refused("它不是从别处装来的，没有新的可拿");
        const got = await action.run({ from, names: [name] }, "");
        if (!got.ok) throw new Refused(got.text);
      } else if (body.act !== undefined || !core.skills.remove(name)) throw new Refused("没有这个技能");
      core.journal.add("did", { text: `主人在网页上${({ on: "启用", off: "停用", update: "更新" } as Record<string, string>)[String(body.act)] ?? "删掉"}了技能 ${name}` });
      core.changed();
    },
    /** MCP 服务：填密钥、改级别、停用、重连、删掉。装不用来这里，跟它说就行。 */
    mcp: async body => {
      if (!mcp) throw new Refused("试用时没有 MCP");
      const name = text(body, "name", 30);
      if (body.act === "keys") {
        const keys = Object.entries(body.keys && typeof body.keys === "object" ? body.keys : {}).filter((one): one is [string, string] => typeof one[1] === "string" && !!one[1].trim() && one[1].length < 10_000);
        if (!keys.length) throw new Refused("还没填");
        await mcp.setKeys(name, Object.fromEntries(keys.map(([key, value]) => [key, value.trim()])));
      } else if (body.act === "level") mcp.setLevel(name, text(body, "tool", 200), text(body, "level", 20) as Level, "主人");
      else if (body.act === "on" || body.act === "off") await mcp.setOn(name, body.act === "on");
      else if (body.act === "remove") await mcp.remove(name);
      else if (body.act === "again") await mcp.again(name);
      else throw new Refused("没有这种事");
      core.journal.add("did", { text: `主人在网页上改了 MCP 服务 ${name}：${({ keys: "填了密钥", level: `${String(body.tool)} 定成 ${String(body.level)}`, on: "启用", off: "停用", remove: "删掉", again: "重连" } as Record<string, string>)[body.act]}` });
      core.changed();
    },
    /** 配一台新设备。凭据只在这一次给出来。 */
    pair: async (body, signal) => {
      const name = typeof body.name === "string" ? body.name.trim() : "", kind = body.kind === "pet" || body.kind === "node" ? body.kind : "phone";
      devices.check(name, kind);
      await nod(() => core.t("配一台新的{0}：{1}{2}", core.t(({ pet: "桌宠", node: "干活的电脑", phone: "手机" } as const)[kind]), name, kind === "node" ? "" : core.t("。它能替你说话、点同意")), body, signal);
      const uri = door.pair(name, kind);
      core.journal.add("did", { text: `主人配了一台新设备：${name}` });
      core.changed();
      return { packaged, uri };
    },
    forget: body => {
      const id = text(body, "id", 40);
      browsers.remove(id);
      for (const page of [...pages.values()]) if (page.browser === id) page.close();
      core.journal.add("did", { text: "主人撤掉了一个认过的浏览器" });
      core.changed();
    },
    unpair: body => {
      const device = devices.remove(text(body, "id", 40));
      for (const row of core.gate.open()) {
        if (row.state === "counting" && JSON.parse(row.cause).deviceId === device.id) core.gate.cancel(row.id, "发起操作的设备已撤掉");
      }
      door.refresh();
      core.journal.add("did", { text: `主人撤掉了设备：${device.name}` });
      core.changed();
    },
    forward: body => {
      if (!lab) throw new Refused("真用的时候不能拨钟");
      if (forwarding) throw new Refused("正在拨");
      const minutes = Number(body.minutes);
      if (body.to !== "next" && !(minutes >= 1 && minutes <= 31 * 24 * 60)) throw new Refused("一次最多拨 31 天");
      void forward(body.to === "next" ? 7 * DAY : minutes * MINUTE, body.to === "next").catch(error => { problem = () => human(String(error)); push(); });
    },
    world: body => { if (!lab) throw new Refused("真用的时候没有模拟的外面"); outside(lab, body, text); },
  };
  /** 主人在自己的终端里拿一次性码的那一行。 */
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  const getCode = packaged ? `${quote(process.execPath)} code` : `bun run ${quote(join(import.meta.dir, "code.ts"))}`;
  const command = dir === join(homedir(), ".xuanwu/core-home") ? getCode : `${getCode} --dir ${quote(dir)}`;
  /** 这台电脑上的 Codex、Claude 用的窄凭据，每次开机换一个。 */
  const key = real ? `xn_${randomBytes(32).toString("base64url")}` : "";
  const server = Bun.serve({
    hostname: "127.0.0.1", port: options.port, development: false, maxRequestBodySize: MAX_FILE + 64 * 1024,
    routes: { "/": page },
    async fetch(request, server) {
      const url = new URL(request.url);
      const host = request.headers.get("host") ?? "";
      const origin = request.headers.get("origin");
      // 只认本机自己的页面。别的网站借浏览器发来的、换了主机名绕进来的都不收。
      if (![`127.0.0.1:${server.port}`, `localhost:${server.port}`].includes(host) || (origin && origin !== `http://${host}`)) return new Response("不收", { status: 403 });
      if (request.method === "GET" && url.pathname === "/api/alive") return Response.json({ ok: true });
      if (key && url.pathname.startsWith(OUTSIDE) && !origin) return carries(request, key) ? fromOutside(core, request, url.pathname, HERE) : Response.json({ message: "凭据不对" }, { status: 401 });
      // 真用时还要认是不是主人的浏览器：同一台电脑上别的程序也发得出上面那些头。
      const mine = browsers.owner(request, server.port!);
      if (real && request.method === "POST" && url.pathname === "/api/enter") {
        try {
          const { code } = await request.json() as { code?: unknown };
          const token = browsers.enter(typeof code === "string" ? code.slice(0, 100) : "", request.headers.get("user-agent") ?? "");
          core.journal.add("did", { text: "主人用一次性的码认了一个浏览器" });
          core.changed();
          return Response.json({}, { headers: { "set-cookie": cookieOf(token, server.port!) } });
        } catch (error) { return Response.json({ error: human(error instanceof Refused ? error.message : "内容没写对") }, { status: 409 }); }
      }
      if (real && !mine && url.pathname.startsWith("/api/")) return Response.json({ error: human("还没认过这个浏览器，刷新一下"), command }, { status: 401 });
      const subjectOwner = { workspace: request.headers.get("sec-xuanwu-workspace") === "1", actor: `browser:${mine?.id ?? "lab"}`, current: () => !real || browsers.owner(request, server.port!)?.id === mine?.id };
      if (request.method === "GET" && url.pathname.startsWith("/api/") && subjectGET(url.pathname.slice(5))) return await readSubjects(core, url.pathname.slice(5), url, subjectOwner, request.signal);
      if (request.method === "POST" && url.pathname === "/api/subject") {
        if (!origin || !request.headers.get("content-type")?.startsWith("application/json")) return new Response("只收本机网页的 JSON", { status: 415 });
        if (Number(request.headers.get("content-length") ?? Infinity) > 96_000) return new Response("太长了", { status: 413 });
        const body: unknown = await request.json().catch(() => null);
        return await writeSubject(core, body, subjectOwner, request.signal);
      }
      if (request.method === "GET" && url.pathname === "/api/state") return Response.json(state(), mine ? { headers: { "set-cookie": mine.cookie } } : {});
      if (request.method === "GET" && url.pathname === "/api/usage") return usageOf(core, url.searchParams, known(), name => nodes ? nodes.homeOf(name) : home);
      if (request.method === "GET" && url.pathname === "/api/talk") return historyOf(core, url.searchParams);
      // 在授权页点了同意，浏览器跳回来。
      if (request.method === "GET" && url.pathname === "/oauth/mcp" && mcp) {
        const words = await mcp.callback(url).catch((error: unknown) => `没成：${error instanceof Error ? error.message : String(error)}`);
        return new Response(words, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
      }
      // 技能里的一个文件，点开看。
      if (request.method === "GET" && url.pathname === "/api/skill") {
        try { return new Response(core.skills.read(url.searchParams.get("name") ?? "", url.searchParams.get("file") ?? ""), { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" } }); } catch (error) { return new Response(error instanceof Refused ? error.message : "读不出来", { status: 404 }); }
      }
      // 插件那一页上点开的一个。
      if (request.method === "GET" && url.pathname === "/api/page") {
        try { return Response.json(await core.packages.find(pack => pack.id === url.searchParams.get("id"))?.page?.show?.(url.searchParams.get("item") ?? "") ?? {}, { headers: { "cache-control": "no-store" } }); } catch (error) { if (error instanceof Refused) return Response.json({ error: human(error.message) }, { status: 404 }); throw error; }
      }
      // 输入框里 @ 得到的：代码 AI 和项目。
      if (request.method === "GET" && url.pathname === "/api/agents") return Response.json(agents());
      // 全部记录，一行一条，带上是谁的哪封信引起的。
      if (request.method === "GET" && url.pathname === "/api/trace") {
        const rows = core.store.all("select j.*, (select text from journal t where t.kind='turn' and t.turn=j.turn) cause from journal j order by j.id");
        return new Response(rows.map(row => JSON.stringify(row)).join("\n"), { headers: { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": "attachment; filename=xuanwu-trace.jsonl", "cache-control": "no-store" } });
      }
      if (request.method === "GET" && url.pathname === "/api/events") {
        server.timeout(request, 0);
        if (url.searchParams.has("session")) return core.packages.find(pack => pack.id === "remote")
          ?.sessionEvents?.(url.searchParams, request.signal, subjectOwner.current) ?? new Response(null, { status: 204 });
        return events(request.signal, mine?.id);
      }
      if (request.method === "GET" && url.pathname.startsWith("/api/file/")) return core.attachments.response(url.pathname.slice("/api/file/".length)) ?? new Response("没有这个附件", { status: 404 });
      // 表单别的网站也发得出来，所以一定要带着自己页面的来源。
      if (request.method === "POST" && url.pathname === "/api/upload" && origin) {
        const file = await request.formData().then(form => form.get("file"), () => undefined);
        try { return file instanceof File ? Response.json(await core.attachments.add(file), { status: 201 }) : Response.json({ error: human("没有收到文件") }, { status: 400 }); } catch (error) { if (error instanceof Refused) return Response.json({ error: human(error.message) }, { status: 400 }); throw error; }
      }
      const name = url.pathname.startsWith("/api/") ? url.pathname.slice(5) : "";
      if (request.method !== "POST" || !Object.hasOwn(doors, name)) return new Response("没有这个地址", { status: 404 });
      if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response("只收 JSON", { status: 415 });
      try {
        const body: unknown = await request.json();
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Refused("内容没写对");
        server.timeout(request, 0); // 有的要等主人去别处点
        const answer = await doors[name](body as Body, request.signal);
        return Response.json(answer ?? {}, Object.hasOwn(privateActions, name) ? { headers: { "cache-control": "no-store" } } : {});
      } catch (error) {
        if (Object.hasOwn(privateActions, name)) return Response.json({ error: human(error instanceof Refused ? error.message : privateActions[name] + "，请重试。") }, { status: 409, headers: { "cache-control": "no-store" } });
        if (error instanceof NeedsCode) return Response.json({ error: human(error.message), command }, { status: 428 });
        if (error instanceof Refused || error instanceof SyntaxError) return Response.json({ error: human(error.message) }, { status: 409 });
        console.error("[core] 网页请求出错", error);
        return Response.json({ error: human("出错了，看一下终端里的日志") }, { status: 500 });
      }
    },
  });
  port = server.port!;
  if (key) keepKey(home, `http://127.0.0.1:${port}`, key);
  brains.models?.start(push);
  mcp?.start();

  const events = (signal: AbortSignal, browser?: string) => eventStream(signal, 15_000, (send, close) => {
    pages.set(send, { close, browser });
    send(`data: ${JSON.stringify(state())}\n\n`);
    return () => { pages.delete(send); };
  });
  void backup?.check();
  const daily = backup && setInterval(() => { void backup.check(); }, MINUTE);
  // 过期没用的配对码到点就清，一台设备都没有了就关门。
  let beat = Date.now(), today = dayKey(clock.now());
  const timer = setInterval(() => {
    // 卡住的时候网页什么都收不到，至少日志里要看得见。
    const late = Date.now() - beat - 500; // beat 在上一次开始时记，办得慢也算
    if (late > 2000) console.error(`[core] ${new Date().toISOString()} 卡了 ${(late / 1000).toFixed(1)} 秒，这段时间网页没反应（电脑睡着也会这样）`);
    beat = Date.now();
    core.tick(); door.refresh();
    const day = dayKey(clock.now());
    if (today !== day) { today = day; push(); }
  }, 500);
  door.refresh();
  core.tick();
  return {
    url: `http://127.0.0.1:${server.port}`, doorUrl: () => door.url, core, world: lab?.world, projects,
    async stop() { clearInterval(daily); clearInterval(timer); asks.close(); setup?.stop(); halt(); pusher.close(); door.close(); nodes?.close(); core.close(); projects.close(); void mcp?.close(); void server.stop(true); await Promise.all([backup?.stop(), coders?.stop(), brains.models?.close()]); },
  };
}
