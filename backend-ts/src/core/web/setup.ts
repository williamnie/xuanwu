import { randomInt } from "node:crypto";
import type { SourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { Refused } from "../turn.ts";

/** 首次设置里要动手的事：装工具，登录消息账号，认出哪个号是主人。真的怎么装、怎么登在 setupReal.ts。 */
export const TOOLS = ["codex", "claude", "herdr", "dws", "lark-cli"] as const;
export type ToolId = typeof TOOLS[number];
const NEEDS_NPM: readonly ToolId[] = ["codex", "claude", "lark-cli"];
const ACCOUNTS = { dingtalk: "dws", "feishu-user": "lark-cli" } as const;
export type AccountId = keyof typeof ACCOUNTS;

export interface ToolView { id: ToolId; ready: boolean; version: string; /** 装了但用不了，说为什么。 */ problem?: string; /** 要先装 Node.js 才装得了。 */ needsNode: boolean; state?: "running" | "failed"; output?: string }
/** tool 先装工具；login 等主人打开链接；code 等主人发一句带码的话；found 认出来了，等主人点头；ready 可以直接接上。 */
export interface AccountView { step: "tool" | "login" | "code" | "found" | "ready" | "failed"; tool?: ToolId; output?: string; link?: string; code?: string; self?: string; name?: string }
export interface SetupView { tools?: ToolView[]; accounts: Partial<Record<AccountId, AccountView>> }

export interface SetupDeps {
  changed(): void;
  /** 装好以后重新认一遍代码 AI，不用重启。 */
  refresh(): Promise<void>;
  npm(): boolean;
  /** missing 是没装，空的是能用。 */
  check(id: ToolId): Promise<{ version: string; reason: string }>;
  /** 返回没装成的原因，空的是装完了。 */
  install(id: ToolId, say: (text: string) => void): Promise<string>;
  signedIn(id: AccountId): Promise<boolean>;
  login(id: AccountId, say: (text: string) => void): { done: Promise<string>; stop(): void };
  /** 先不分是谁，把新消息听一阵。gone 是自己断了的原因。 */
  listen(on: (line: SourceEventLine) => void): { gone: Promise<string>; stop(): Promise<void> };
  /** 已经知道的本人编号。 */
  self(id: AccountId): string;
  /** 等主人发那句话，最多等多久。 */
  patience?: number;
}

const KEEP = 4000;

export class Setup {
  private tools: ToolView[] | undefined;
  private looking: Promise<void> | undefined;
  private readonly accounts = new Map<AccountId, { view: AccountView; stop?: () => void; over?: boolean }>();
  constructor(private readonly o: SetupDeps) {}

  view(): SetupView {
    return { ...(this.tools ? { tools: this.tools.map(one => ({ ...one })) } : {}), accounts: Object.fromEntries([...this.accounts].map(([id, one]) => [id, { ...one.view }])) };
  }

  look(): Promise<void> {
    return this.looking ??= (async () => {
      const node = this.o.npm();
      const next = await Promise.all(TOOLS.map(async (id): Promise<ToolView> => {
        const { version, reason } = await this.o.check(id).catch((error: unknown) => ({ version: "", reason: String(error) }));
        const busy = this.tools?.find(one => one.id === id && one.state === "running");
        return { id, ready: !reason, version, needsNode: !node && NEEDS_NPM.includes(id), ...(reason && reason !== "missing" ? { problem: reason } : {}), ...(busy ? { state: busy.state, output: busy.output } : {}) };
      }));
      // 看的时候正好装上或装坏了的，以装的那边为准。
      this.tools = next.map(one => { const now = this.tools?.find(old => old.id === one.id); return now?.state && !one.ready ? { ...one, state: now.state, output: now.output } : one; });
      this.o.changed();
    })().finally(() => { this.looking = undefined; });
  }

  install(id: string): void {
    const tool = this.tools?.find(one => one.id === id);
    if (!tool) throw new Refused("没有这个工具");
    if (tool.state === "running") return;
    if (tool.ready) throw new Refused("已经装好了");
    if (tool.needsNode) throw new Refused("要先装 Node.js，装好以后点“重新检查”");
    Object.assign(tool, { state: "running", output: "" });
    void this.run(tool.id);
    this.o.changed();
  }

  private async run(id: ToolId): Promise<void> {
    // 装到一半重新检查过，名单就是新的一份，每次都现找。
    const row = () => this.tools!.find(one => one.id === id)!;
    const why = await this.o.install(id, text => { row().output = `${row().output ?? ""}${text}\n`.slice(-KEEP); this.o.changed(); }).catch((error: unknown) => error instanceof Error ? error.message : String(error));
    const { version, reason } = why ? { version: "", reason: why } : await this.o.check(id).catch((error: unknown) => ({ version: "", reason: String(error) }));
    const tool = row();
    if (reason) Object.assign(tool, { state: "failed", output: `${tool.output ?? ""}${reason === "missing" ? "装完了，但还是找不到它" : reason}`.slice(-KEEP) });
    else {
      await this.o.refresh().catch(error => console.error("[core] 装完没认出来", error));
      Object.assign(tool, { ready: true, version, state: undefined, output: undefined, problem: undefined });
    }
    this.o.changed();
  }

  /** 从头走一遍：缺工具就停在那，登过的不再登，认过的不再问。 */
  async signIn(given: string): Promise<void> {
    if (!Object.hasOwn(ACCOUNTS, given)) throw new Refused("这个账号不能在这里登录");
    const id = given as AccountId, tool = ACCOUNTS[id];
    this.cancel(id);
    const mine: { view: AccountView; stop?: () => void; over?: boolean } = { view: { step: "login" } };
    this.accounts.set(id, mine);
    const show = (view: AccountView) => { if (mine.over) return; mine.view = view; this.o.changed(); };
    const { reason } = await this.o.check(tool);
    if (mine.over) return;
    if (reason && !this.tools) void this.look();
    if (reason) return show({ step: "tool", tool, ...(reason === "missing" ? {} : { output: reason }) });
    if (await this.o.signedIn(id)) return this.identify(id, mine, show);
    if (mine.over) return;
    let output = "";
    const login = this.o.login(id, text => {
      output = `${output}${text}\n`.slice(-KEEP);
      // 飞书先后给两条：先建应用，再登录。要打开的总是最新那条。
      const link = output.match(/https:\/\/[^\s"'<>，。）]+/g)?.at(-1);
      show({ step: "login", output, ...(link ? { link } : {}) });
    });
    mine.stop = login.stop;
    show(mine.view);
    void login.done.then(async why => {
      mine.stop = undefined;
      if (mine.over) return;
      if (why || !await this.o.signedIn(id)) return show({ step: "failed", output: `${output}${why || "没登录上，再试一次"}` });
      this.identify(id, mine, show);
    }).catch((error: unknown) => show({ step: "failed", output: String(error) }));
  }

  /** 钉钉只给消息里的人编号，不告诉你自己是哪个：让主人发一句只有这里知道的话，发的人就是主人。 */
  private identify(id: AccountId, mine: { stop?: () => void; over?: boolean }, show: (view: AccountView) => void): void {
    if (mine.over) return;
    if (id !== "dingtalk" || this.o.self(id)) return show({ step: "ready" });
    const code = `玄武 ${randomInt(100_000, 1_000_000)}`;
    let done = false;
    const heard = (line: SourceEventLine) => {
      const { key, name } = line.sender;
      // name: 开头的是没给编号、只知道名字的，重名就认错人了。
      if (done || !key || key.startsWith("name:") || !line.text.includes(code)) return;
      void end(() => show({ step: "found", self: key, name }));
    };
    const end = async (then: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      mine.stop = undefined;
      // 等它跟钉钉断干净，不然接着接上会说已经有人在收。
      await listening.stop();
      then();
    };
    const listening = this.o.listen(heard);
    const timer = setTimeout(() => void end(() => show({ step: "failed", output: "等了五分钟没收到那句话，再试一次" })), this.o.patience ?? 5 * 60_000);
    timer.unref?.();
    mine.stop = () => void end(() => {});
    void listening.gone.then(why => end(() => show({ step: "failed", output: why || "收消息的断了，再试一次" })));
    show({ step: "code", code });
  }

  cancel(given: string): void {
    const one = this.accounts.get(given as AccountId);
    if (!one) return;
    one.over = true;
    one.stop?.();
    this.accounts.delete(given as AccountId);
    this.o.changed();
  }
  /** 关门时把开着的都停掉。 */
  stop(): void { for (const id of [...this.accounts.keys()]) this.cancel(id); }

  press(body: Record<string, unknown>): Promise<void> | void {
    const id = typeof body.id === "string" ? body.id : "";
    if (body.act === "look") return this.look();
    if (body.act === "install") return this.install(id);
    if (body.act === "sign") return this.signIn(id);
    if (body.act === "cancel") return this.cancel(id);
    throw new Refused("没有这个按钮");
  }
}
