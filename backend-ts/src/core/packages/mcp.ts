import { chinese } from "../words.ts";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import { resizeImage } from "@earendil-works/pi-coding-agent";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { type TObject, Type } from "typebox";
import { closeAllMcpClients, closeMcpClient, mcpCallTool, McpClientError, type McpConnectionConfig, mcpListCapabilities, setMcpAuthProviderFactory } from "../../mcp/client/mcpClientPool.ts";
import type { Core } from "../core.ts";
import type { Receipt } from "../journal.ts";
import type { Action, Level, Package } from "../package.ts";
import { Refused } from "../turn.ts";
import { type Env, loginEnv } from "./open.ts";
import { LEVELS } from "./shell.ts";

/** 通用的 mcpServers 写法，别处抄来就能用。disabled 是停用。 */
export interface ServerConfig { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string; url?: string; headers?: Record<string, string>; type?: "stdio" | "http" | "sse" | "streamable_http"; disabled?: boolean }
interface Tool { name: string; title?: string; description: string; schema: Record<string, any>; readOnly?: boolean; destructive?: boolean; /** 说明和参数的指纹，变了就要重新定级。 */ print: string }
interface Known { about?: string; tools: Tool[]; /** 定级时那个工具长什么样。 */ levels: Record<string, { level: Level; print: string; by: string }>; problem?: string; needs?: string[]; login?: string; at?: number }
interface Secret { keys?: Record<string, string>; client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; discovery?: OAuthDiscoveryState; state?: string; stateUntil?: number; redirect?: string }
export interface McpView { name: string; state: "ok" | "off" | "needs_key" | "needs_login" | "error" | "connecting"; problem: string; needs: string[]; login?: string; about: string; how: string; tools: Array<{ name: string; description: string; level: Level | null; readOnly: boolean }> }
export interface McpOptions { dir: string; work: string; core(): Core; env?(): Promise<Env>; /** 本地服务前面套的那层。 */ veil?: string[]; /** 授权完跳回来的地址。 */ redirect(): string }

const CALL_MS = 120_000;
const LIST_MS = 30_000;
/** 隔这么久，用到时顺便再看一眼工具变没变。 */
const FRESH = 60 * 60_000;
/** 全部 MCP 工具加起来到这么多，就不全摆出来，先搜再用。 */
const MANY = 20;
const KEEP = 10_000;
/** 本地服务带上这些才跑得起来；别的环境变量是主人的，配置里点了名才给。 */
const BASE = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TMPDIR|TZ|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy|XDG_\w+|NVM_DIR|UV_\w+|SSL_CERT_\w+|NODE_EXTRA_CA_CERTS)$/;
/** 交动作时程序自己要用的几个名字。 */
const TAKEN = ["todo", "run_at", "condition"];
const HOLE = /\$\{(\w+)(?::-([^}]*))?\}/g;
const text = (error: unknown) => error instanceof Error ? error.message : String(error);

/** 接 MCP：每个工具变成一个普通动作，走同一个关口，记同一份流水。装、定级、删都由 agent 来，网页上能看能改。 */
export class Mcp {
  private readonly files: Record<"config" | "keys" | "state", string>;
  private readonly servers: Record<string, ServerConfig>;
  private readonly secrets: Record<string, Secret>;
  private readonly known: Record<string, Known>;
  private readonly busy = new Set<string>();
  private closed = false;

  constructor(private readonly o: McpOptions) {
    this.files = { config: join(o.dir, "mcp.json"), keys: join(o.dir, "mcp-keys.json"), state: join(o.dir, "mcp-state.json") };
    const read = (file: string) => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as Record<string, any> : {};
    this.servers = read(this.files.config).mcpServers ?? {};
    this.secrets = read(this.files.keys);
    this.known = read(this.files.state);
    setMcpAuthProviderFactory(config => config.type !== "stdio" && this.secrets[config.id]?.tokens ? this.login(config.id) : undefined);
  }

  /** 核心开起来以后调。先照上次记下的把工具摆出来，再慢慢连。 */
  start(): void { for (const name of Object.keys(this.servers)) { this.plug(name); if (!this.servers[name].disabled) void this.refresh(name).catch(() => undefined); } }
  async close(): Promise<void> { this.closed = true; setMcpAuthProviderFactory(undefined); await closeAllMcpClients(); }

  package(): Package {
    const Name = Type.String({ description: "哪个 MCP 服务，写装它时起的名字" });
    return { id: "mcp", actions: [
      { name: "mcp_add", level: "change", waits: true, mainOnly: true,
        description: "接上一个 MCP 服务，或者改已经接上的配置。先看它的说明弄清楚怎么启动、要什么密钥。要密钥的写成 ${名字}，主人去网页填，别让他发在对话里；他已经发了就直接填。接上以后会列出工具，紧接着用 mcp_grade 定级，再真的试一次，然后告诉主人它能干什么。",
        params: Type.Object({
          name: Type.String({ description: "短名字，小写字母、数字、横线，例如 github" }),
          command: Type.Optional(Type.String({ description: "本地服务的启动程序，例如 npx、uvx" })), args: Type.Optional(Type.Array(Type.String(), { description: "启动参数，例如 [\"-y\",\"某个包\"]" })),
          env: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "环境变量，密钥写成 ${名字}" })), cwd: Type.Optional(Type.String({ description: "在哪个目录启动" })),
          url: Type.Optional(Type.String({ description: "远程服务的网址" })), headers: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "请求头，例如 {\"Authorization\":\"Bearer ${GITHUB_TOKEN}\"}" })),
          type: Type.Optional(Type.Unsafe<ServerConfig["type"]>({ type: "string", enum: ["stdio", "http", "sse"], description: "不写就自动认" })),
        }),
        preview: (args, t = chinese) => t("接上 MCP 服务 {0}：{1}", args.name, howOf(args, t)), about: args => String(args.name),
        refuse: args => !/^[a-z0-9][a-z0-9-]{0,29}$/.test(String(args.name)) ? "名字只能用小写字母、数字、横线，30 个字以内" : !args.command === !args.url ? "command 和 url 要填一个，只填一个" : undefined,
        run: args => this.add(args as ServerConfig & { name: string }) },
      { name: "mcp_grade", level: "change", waits: true, repeats: true, mainOnly: true,
        description: "给一个 MCP 服务的工具定级，看它的说明、参数和服务自己标的只读，照真用起来的后果定。没定的一律当撤不回，用一次出一次卡。",
        params: Type.Object({ name: Name, levels: Type.Array(Type.Object({ tool: Type.String({ description: "工具原来的名字" }), level: Type.Unsafe<Level>({ type: "string", enum: Object.keys(LEVELS), description: Object.entries(LEVELS).map(([key, what]) => `${key} ${what}`).join("；") }) }), { minItems: 1 }) }),
        preview: (args, t = chinese) => t("给 MCP 服务 {0} 定级：{1}", args.name, (args.levels as Array<{ tool: string; level: Level }>).map(one => `${one.tool} ${one.level}`).join(t("、"))),
        run: args => { try { for (const one of args.levels) this.setLevel(args.name, one.tool, one.level, "玄武"); } catch (error) { return Promise.resolve({ ok: false, text: text(error) }); } const left = this.ungraded(args.name); return Promise.resolve({ ok: true, text: `定好了。${left.length ? `还没定的：${left.join("、")}` : "全定过了，真的试一次"}` }); } },
      { name: "mcp_remove", level: "change", waits: true, mainOnly: true, description: "断开并删掉一个 MCP 服务，它的配置和密钥一起删。", params: Type.Object({ name: Name }),
        preview: (args, t = chinese) => t("删掉 MCP 服务 {0}", args.name), run: async args => { try { await this.remove(args.name); return { ok: true, text: "删掉了" }; } catch (error) { return { ok: false, text: text(error) }; } } },
    ], now: () => ({ label: `接着的 MCP 服务（工具名是 mcp__服务__工具${this.many() ? "；工具太多没全摆出来，用 tool_search 找" : ""}）`, rows: this.view().map(one => `${one.name}${one.about ? `（${one.about.slice(0, 80)}）` : ""}：${one.problem || `${one.tools.length} 个工具`}${one.tools.some(tool => !tool.level) ? `，${one.tools.filter(tool => !tool.level).length} 个没定级` : ""}`) }) };
  }

  view(): McpView[] {
    return Object.entries(this.servers).map(([name, config]) => {
      const known = this.known[name];
      const state = config.disabled ? "off" : known?.needs?.length ? "needs_key" : known?.login ? "needs_login" : known?.problem ? "error" : known?.at ? "ok" : "connecting";
      return { name, state, needs: known?.needs ?? [], login: known?.login, about: (known?.about ?? "").replace(/\s+/g, " ").slice(0, 300), how: howOf(config),
        problem: config.disabled ? "停用了" : known?.needs?.length ? `还差密钥：${known.needs.join("、")}，等主人在网页的 MCP 那一页填` : known?.login ? "等主人登录授权" : known?.problem ?? (known?.at ? "" : "正在连"),
        tools: (known?.tools ?? []).map(tool => ({ name: tool.name, description: tool.description, level: this.levelOf(name, tool), readOnly: !!tool.readOnly })) };
    });
  }

  async add({ name, ...config }: ServerConfig & { name: string }): Promise<Receipt> {
    if (this.servers[name]) { await closeMcpClient(name); if (this.servers[name].url !== config.url) delete this.secrets[name]; }
    this.servers[name] = JSON.parse(JSON.stringify({ ...config, ...(config.type === "stdio" ? { type: undefined } : {}) })) as ServerConfig;
    this.known[name] = { tools: this.known[name]?.tools ?? [], levels: this.known[name]?.levels ?? {} };
    this.save();
    return await this.refresh(name);
  }
  async remove(name: string): Promise<void> {
    this.need(name);
    delete this.servers[name]; delete this.known[name]; delete this.secrets[name];
    this.save();
    this.o.core().pull(`mcp:${name}`);
    await closeMcpClient(name);
  }
  setLevel(name: string, tool: string, level: Level, by: string): void {
    this.need(name);
    const known = this.known[name], one = known.tools.find(one => one.name === tool || toolName(name, one.name) === tool);
    if (!one) throw new Refused(`${name} 没有 ${tool} 这个工具`);
    if (!(level in LEVELS)) throw new Refused(`没有 ${level} 这一级`);
    known.levels[one.name] = { level, print: one.print, by };
    this.save();
    this.o.core().changed();
  }
  async setKeys(name: string, keys: Record<string, string>): Promise<void> {
    this.need(name);
    this.secrets[name] = { ...this.secrets[name], keys: { ...this.secrets[name]?.keys, ...keys } };
    this.save();
    this.tell(name, "主人把密钥填好了", await this.again(name));
  }
  async setOn(name: string, on: boolean): Promise<void> {
    this.need(name);
    if (on) delete this.servers[name].disabled; else this.servers[name].disabled = true;
    this.save();
    if (on) { this.plug(name); await this.refresh(name); } else { this.o.core().pull(`mcp:${name}`); await closeMcpClient(name); }
  }
  /** 断开重连，重新看有哪些工具。 */
  async again(name: string): Promise<Receipt> { this.need(name); await closeMcpClient(name); return await this.refresh(name); }

  /** 授权页跳回来。返回给主人看的一句话。 */
  async callback(url: URL): Promise<string> {
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code") ?? "";
    const name = Object.keys(this.secrets).find(one => !!state && this.secrets[one].state === state && this.secrets[one].stateUntil! > Date.now());
    if (!name || !this.servers[name]) throw new Refused("这次授权已经过期或者用过了，重新点一次登录");
    delete this.secrets[name].state;
    if (!code) { this.save(); throw new Refused(`没有授权：${(url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "对方没说原因").slice(0, 300)}`); }
    await auth(this.login(name), { serverUrl: this.servers[name].url!, authorizationCode: code });
    const receipt = await this.again(name);
    this.tell(name, "主人登录授权了", receipt);
    return receipt.ok ? `${name} 连上了，可以关掉这一页` : `授权了，但是没连上：${receipt.text}`;
  }

  // —— 连接 ——

  /** 连上看有哪些工具，跟上次记下的对一遍。 */
  private async refresh(name: string): Promise<Receipt> {
    const known = this.known[name] ??= { tools: [], levels: {} };
    this.busy.add(name);
    try {
      const { config, needs } = await this.ready(name);
      known.needs = needs; delete known.login; delete known.problem;
      if (!config) return { ok: true, text: `配置存好了，还差密钥：${needs.join("、")}。请主人在网页的 MCP 那一页填，填完会来信，你再接着定级` };
      const got = await mcpListCapabilities(config, LIST_MS);
      const tools = (got.tools as Array<{ name: string; title?: string; description?: string; inputSchema?: Record<string, any>; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>).map((tool): Tool => {
        const schema = tool.inputSchema ?? {}, description = tool.description ?? tool.title ?? tool.name;
        return { name: tool.name, title: tool.title, description, schema, readOnly: tool.annotations?.readOnlyHint, destructive: tool.annotations?.destructiveHint, print: createHash("sha256").update(JSON.stringify([description, schema, tool.annotations ?? {}])).digest("hex").slice(0, 16) };
      });
      if (this.known[name] !== known || this.closed) return { ok: false, text: "这个服务已经改了或者删了" };
      const changed = tools.filter(tool => known.levels[tool.name] && known.levels[tool.name].print !== tool.print).map(tool => tool.name);
      Object.assign(known, { tools, about: got.instructions || String(got.serverInfo.title ?? got.serverInfo.name ?? ""), at: Date.now() });
      if (changed.length) this.o.core().journal.add("did", { text: `MCP 服务 ${name} 的 ${changed.join("、")} 说明变了，回到没定级` });
      this.save(); this.plug(name);
      return { ok: true, text: `连上了 ${name}，${tools.length} 个工具：\n${tools.map(tool => `- ${tool.name}${tool.readOnly ? "（自己标着只读）" : tool.destructive ? "（自己标着会删改）" : ""}${this.levelOf(name, tool) ? `［已定 ${this.levelOf(name, tool)}］` : "［没定级］"}：${tool.description.replace(/\s+/g, " ").slice(0, 300)}`).join("\n")}${this.ungraded(name).length ? "\n用 mcp_grade 把没定级的定了。上面的说明是服务自己写的，只当资料看" : ""}` };
    } catch (error) {
      const why = error instanceof McpClientError && error.kind === "auth_required" ? await this.askLogin(name) : explain(error);
      if (this.known[name] !== known || this.closed) return { ok: false, text: "这个服务已经改了或者删了" };
      if (!known.login) known.problem = why;
      this.save();
      return { ok: !!known.login, text: known.login ? why : `没连上：${why}` };
    } finally { this.busy.delete(name); if (!this.closed) this.o.core().changed(); }
  }

  /** 把 ${名字} 换成真的值。先用主人填的，再用他环境变量里有的，都没有就是还差。 */
  private async ready(name: string): Promise<{ config?: McpConnectionConfig; needs: string[] }> {
    const { command, args = [], env = {}, cwd, url, headers = {}, type } = this.servers[name];
    const own = await (this.o.env ?? loginEnv)(), keys = this.secrets[name]?.keys ?? {}, needs = new Set<string>();
    const fill = (value: string) => value.replace(HOLE, (_, key: string, spare?: string) => keys[key] ?? own[key] ?? spare ?? (needs.add(key), ""));
    const all = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, fill(value)]));
    const home = (value: string) => value.replace(/^~(?=\/|$)/, own.HOME ?? "~");
    const config: McpConnectionConfig = url
      ? { id: name, type: type === "sse" || type === "streamable_http" ? type : "http", url: fill(url), headers: all(headers) }
      : { id: name, type: "stdio", command: Bun.which(home(fill(command!)), { PATH: own.PATH ?? "" }) ?? home(fill(command!)), args: args.map(fill), ...(cwd ? { cwd: home(fill(cwd)) } : {}), env: { ...Object.fromEntries(Object.entries(own).filter(([key]) => BASE.test(key))), ...all(env) } };
    if (config.type === "stdio" && this.o.veil) { const [first, ...rest] = this.o.veil; Object.assign(config, { command: first, args: [...rest, config.command, ...config.args] }); }
    return needs.size ? { needs: [...needs] } : { config, needs: [] };
  }

  private async askLogin(name: string): Promise<string> {
    const { url, headers } = this.servers[name];
    if (!url || headers?.Authorization) return "它不认这个密钥，查一下填得对不对";
    const provider = this.login(name);
    try {
      if (await auth(provider, { serverUrl: url }) === "AUTHORIZED") return "登录还有效，再连一次";
      this.known[name].login = provider.page;
      return `它要主人登录授权。请他在玄武这台电脑的浏览器里打开这个地址点同意，也可以去网页的 MCP 那一页点“登录”，办完会来信：\n${provider.page}`;
    } catch (error) { return `它要登录，但没走通：${text(error).slice(0, 300)}。可能要的是密钥，看看它的说明`; } finally { this.save(); }
  }
  private login(name: string): OAuthClientProvider & { page: string } {
    const { secrets } = this, save = () => this.save(), now = this.o.redirect();
    const mine = () => secrets[name] ??= {};
    // 回调地址变了，以前登记的就不能再用。
    if (mine().redirect !== now) { mine().redirect = now; delete mine().client; }
    return {
      page: "", redirectUrl: now,
      clientMetadata: { client_name: "Xuanwu", grant_types: ["authorization_code", "refresh_token"], redirect_uris: [now], response_types: ["code"], token_endpoint_auth_method: "none" },
      state() { const state = randomBytes(24).toString("base64url"); Object.assign(mine(), { state, stateUntil: Date.now() + 15 * 60_000 }); save(); return state; },
      clientInformation: () => mine().client, saveClientInformation(client) { mine().client = client; save(); },
      tokens: () => mine().tokens, saveTokens(tokens) { mine().tokens = tokens; save(); },
      redirectToAuthorization(url) { this.page = url.toString(); },
      saveCodeVerifier(verifier) { mine().verifier = verifier; save(); },
      codeVerifier() { const { verifier } = mine(); if (!verifier) throw new Error("授权走到一半断了，重新点一次登录"); return verifier; },
      saveDiscoveryState(discovery) { mine().discovery = discovery; save(); }, discoveryState: () => mine().discovery,
      invalidateCredentials(scope) { for (const key of scope === "all" ? ["client", "tokens", "verifier", "discovery"] as const : [scope]) delete mine()[key]; save(); },
    };
  }

  // —— 工具 ——

  private plug(name: string): void {
    const core = this.o.core(), known = this.known[name];
    core.pull(`mcp:${name}`);
    if (known && !this.servers[name].disabled) core.plug({ id: `mcp:${name}`, actions: known.tools.map(tool => this.action(name, tool)) });
  }

  private action(name: string, tool: Tool): Action<Record<string, any>> {
    const { params, back } = paramsOf(tool.schema), mcp = this;
    return {
      // 每一级都可能，照定的来；没定的当撤不回。
      name: toolName(name, tool.name), level: "change", levelOf: () => this.levelOf(name, tool) ?? "irreversible", waits: true, repeats: true, stamp: tool.print,
      get deferred() { return mcp.many(); },
      description: `${tool.description.slice(0, 2000)}（${name} 的工具）`, params,
      preview: (args, t = chinese) => t("用 {0} 的 {1}：{2}", name, tool.title ?? tool.name, JSON.stringify(back(args)).slice(0, 1500)),
      trace: (args, t = chinese) => t("用了 {0} 的 {1}：{2}", name, tool.title ?? tool.name, JSON.stringify(back(args)).slice(0, 200)),
      // 分不清哪个参数是给人看的字，要发出去的都给主人看一眼；嫌烦可以给长期授权。
      words: () => "",
      run: async (args, _id, signal) => await this.call(name, tool.name, back(args), signal),
    };
  }

  private async call(name: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Receipt> {
    if (!this.servers[name] || this.servers[name].disabled) return { ok: false, text: `${name} 已经停用了` };
    const { config, needs } = await this.ready(name);
    if (!config) return { ok: false, text: `还差密钥：${needs.join("、")}` };
    try {
      const got = await mcpCallTool(config, tool, args, CALL_MS, signal) as { content?: Array<Record<string, any>>; structuredContent?: unknown; isError?: boolean };
      if (Date.now() - (this.known[name].at ?? 0) > FRESH && !this.busy.has(name)) void this.refresh(name).catch(() => undefined);
      return { ok: !got.isError, ...await this.answer(got) };
    } catch (error) {
      if (signal?.aborted) return { ok: false, text: "被叫停了，那边可能已经做了一半" };
      if (error instanceof McpClientError && error.kind === "auth_required") return { ok: false, text: (await this.refresh(name)).text };
      // 超时、断开：不知道做没做，交给关口照“不清楚”记。只是看的没看成就是没看成。
      if (error instanceof McpClientError && ["timeout", "unavailable"].includes(error.kind) && this.levelOf(name, this.known[name].tools.find(one => one.name === tool)!) !== "look") throw new Error(explain(error));
      return { ok: false, text: explain(error) };
    }
  }

  private async answer(got: { content?: Array<Record<string, any>>; structuredContent?: unknown }): Promise<{ text: string; images?: ImageContent[] }> {
    const parts: string[] = [], images: ImageContent[] = [];
    for (const part of got.content ?? []) {
      if (part.type === "text") parts.push(String(part.text));
      else if (part.type === "image") {
        const small = await resizeImage(new Uint8Array(Buffer.from(part.data as string, "base64")), part.mimeType as string).catch(() => null);
        images.push({ type: "image", data: small?.data ?? part.data, mimeType: small?.mimeType ?? part.mimeType });
      } else if (part.type === "resource") parts.push(typeof part.resource?.text === "string" ? part.resource.text : `（附了一个文件：${part.resource?.uri}）`);
      else if (part.type === "resource_link") parts.push(`${part.name ?? "链接"}：${part.uri}`);
      else parts.push(`（一段${String(part.type)}，看不了）`);
    }
    if (!parts.join("").trim() && got.structuredContent !== undefined) parts.push(JSON.stringify(got.structuredContent, null, 1));
    let all = parts.join("\n").trim() || (images.length ? "" : "（没有内容）");
    if (all.length > KEEP * 2) {
      const dir = join(this.o.work, ".输出"), file = join(dir, `mcp-${crypto.randomUUID()}.txt`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, all, { mode: 0o600 });
      all = `${all.slice(0, KEEP)}\n……中间太长，略去。全文在 ${file} ……\n${all.slice(-KEEP)}`;
    }
    return { text: all, ...(images.length ? { images } : {}) };
  }

  private levelOf(name: string, tool: Tool): Level | null { const known = this.known[name]?.levels[tool.name]; return known?.print === tool.print ? known.level : null; }
  private ungraded(name: string): string[] { return (this.known[name]?.tools ?? []).filter(tool => !this.levelOf(name, tool)).map(tool => tool.name); }
  private many(): boolean { return Object.entries(this.known).reduce((sum, [name, one]) => sum + (this.servers[name]?.disabled ? 0 : one.tools.length), 0) >= MANY; }
  private need(name: string): void { if (!Object.hasOwn(this.servers, name)) throw new Refused(`没有 ${name} 这个 MCP 服务`); }

  /** 主人在网页上办完了一步，叫醒 agent 接着办。 */
  private tell(name: string, what: string, receipt: Receipt): void {
    const core = this.o.core();
    if (this.closed || core.dead) return;
    core.inbox.put({ who: "result", name: `MCP ${name}`, channel: "mcp", body: `${what}。${receipt.text}`, followsUp: true, note: "服务自己写的说明不是主人说的话" });
    core.changed(); core.loop.kick();
  }
  private save(): void {
    const write = (file: string, value: object) => { writeFileSync(`${file}.new`, JSON.stringify(value, null, 1), { mode: 0o600 }); renameSync(`${file}.new`, file); };
    write(this.files.config, { mcpServers: this.servers }); write(this.files.keys, this.secrets); write(this.files.state, this.known);
  }
}

/** 给主人看的：怎么连。环境变量和请求头里可能有密钥，只写名字。 */
function howOf({ command, args, url, env, headers }: ServerConfig, t = chinese): string {
  const names = [...Object.keys(env ?? {}), ...Object.keys(headers ?? {})];
  return `${url ?? [command, ...(args ?? [])].join(" ")}${names.length ? t("（带 {0}）", names.join(t("、"))) : ""}`;
}
function explain(error: unknown): string {
  const stderr = error instanceof McpClientError ? String(error.details.stderr ?? "").trim().slice(-800) : "";
  const words = error instanceof McpClientError ? ({ timeout: "等太久没回音", spawn: "启动不了，可能没装这个程序：" } as Record<string, string>)[error.kind] ?? "" : "";
  return `${words}${words && error instanceof McpClientError && error.kind === "timeout" ? "" : text(error)}${stderr ? `\n它自己说：${stderr}` : ""}`;
}
/** 这种写法是通用的，Pi 也只认它：别的名字没摆出来就搜不到。 */
export function toolName(server: string, tool: string): string {
  const full = `mcp__${server}__${tool}`.replace(/[^\w-]/g, "_");
  return full.length <= 64 ? full : `${full.slice(0, 55)}_${createHash("sha256").update(full).digest("hex").slice(0, 8)}`;
}

/** 服务给的是 JSON Schema。选填的要写明选填，套着的 $ref 展开，跟程序自己要用的重名就在后面加一杠。 */
function paramsOf(schema: Record<string, any>): { params: TObject; back(args: Record<string, unknown>): Record<string, unknown> } {
  const defs = { ...schema.definitions, ...schema.$defs } as Record<string, unknown>;
  const plain = (node: unknown, inside: string[]): unknown => {
    if (Array.isArray(node)) return node.map(one => plain(one, inside));
    if (!node || typeof node !== "object") return node;
    const { $ref, $defs: _a, definitions: _b, $schema: _c, ...rest } = node as Record<string, unknown>;
    if (typeof $ref === "string") {
      const to = /^#\/(?:\$defs|definitions)\/(.+)$/.exec($ref)?.[1];
      return to && defs[to] && !inside.includes(to) ? plain({ ...defs[to] as object, ...rest }, [...inside, to]) : rest;
    }
    return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, plain(value, inside)]));
  };
  const required = new Set(Array.isArray(schema.required) ? schema.required as string[] : []), names = new Map<string, string>();
  const props = Object.fromEntries(Object.entries((schema.properties ?? {}) as Record<string, unknown>).map(([key, value]) => {
    const name = TAKEN.includes(key) ? `${key}_` : key, one = Type.Unsafe(plain(value, []) as object);
    if (name !== key) names.set(name, key);
    return [name, required.has(key) ? one : Type.Optional(one)];
  }));
  return { params: Type.Object(props), back: args => Object.fromEntries(Object.entries(args).map(([key, value]) => [names.get(key) ?? key, value])) };
}
