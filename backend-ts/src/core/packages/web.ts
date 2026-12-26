import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { searchWeb, type WebSearchProvider } from "../../pi/tools/webSearch/client.ts";

export interface Hit { title: string; url: string; snippet: string }
/** 我们自己的“搜网页”工具背后接的那一家。 */
export interface SearchTool { id: string; search(query: string, signal: AbortSignal): Promise<Hit[]> }
/** 模型服务商自带的搜索：在它那边边想边搜，不用转手，快也省。hosted 原样放进请求的工具里。 */
export interface HostedSearch { id: string; hosted: object }
/** 用谁来搜。换一家只换这里。 */
export type WebSource = SearchTool | HostedSearch | { id: string; problem: string };
export interface SearchSettings { provider?: string; endpoint?: string; apiKey?: string }

const LIMIT = 8;
export const searchProviders = ["codex", "brave", "tavily", "searxng", "custom"] as const;
export const needsKey = (id: string) => id === "brave" || id === "tavily";
export const needsAddress = (id: string) => id === "searxng" || id === "custom";
export const canHost = (helper?: string) => helper === "openai" || helper === "openai-codex";

export function sourceOf(settings: SearchSettings, helper?: string): WebSource {
  const id = settings.provider || "codex";
  if (id === "codex") {
    if (canHost(helper)) return { id, hosted: { type: "web_search" } };
    return { id, problem: "还没配搜索。这个帮手用不了自带搜索，请在“模型”里另选搜索服务。给我网址，我也能直接读。" };
  }
  if (!searchProviders.some(one => one === id)) throw new Error(`不认识的搜索：${id}`);
  if (needsKey(id) && !settings.apiKey) throw new Error(`用 ${id} 搜索要先填密钥`);
  if (needsAddress(id) && !settings.endpoint) throw new Error(`用 ${id} 搜索要先填地址`);
  return { id, async search(query, signal) {
    const cut = new Promise<never>((_, no) => signal.addEventListener("abort", () => no(new Error("停了")), { once: true }));
    const { apiKey, endpoint } = settings;
    // 服务可能把密钥原样退回，错误原文和带密钥的结果都不能交给模型。
    const hits = await Promise.race([searchWeb({ provider: id as WebSearchProvider, endpoint, apiKey }, query, LIMIT), cut])
      .catch(() => { throw new Error(signal.aborted ? "停了" : needsKey(id) ? "搜索失败，请检查密钥和服务余额。" : "搜索失败，请检查地址和服务是否可用。"); });
    if (apiKey && hits.some(hit => Object.values(hit).some(value => value.includes(apiKey) || value.includes(encodeURIComponent(apiKey))))) {
      throw new Error("搜索结果里带了密钥，已拦下。");
    }
    return hits;
  } };
}

/** 本机和内网。198.18 开头的不算：有的网关先回这种地址，审计过再放行，那是正常的。 */
const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
/** IPv6 只放行公网那一段，再去掉能包着 IPv4 地址的。 */
const outside6 = new BlockList();
outside6.addSubnet("2000::", 3, "ipv6");
const wrapped6 = new BlockList();
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) wrapped6.addSubnet(net, bits, "ipv6");
export const isPublic = (ip: string) => isIP(ip) === 4 ? !inside.check(ip, "ipv4") : isIP(ip) === 6 && outside6.check(ip, "ipv6") && !wrapped6.check(ip, "ipv6");

export interface ReadOptions { /** 每连一个网址之前叫一次，跳转的也算。 */ seen?(url: string): void; resolve?(host: string): Promise<string[]>; /** 只给测试用：放行的地址。 */ allow?: string[] }
const MAX_BYTES = 2_000_000;
const MAX_TEXT = 12_000;

/** 读一个公网网页的文字。每次跳转都重新核对，连的就是核对过的那个地址。不带任何登录。 */
export async function readablePage(address: string, signal: AbortSignal, options: ReadOptions = {}): Promise<string> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    options.seen?.(url.href);
    const reply = await get(url, limit, options);
    if (!reply.next) return await toText(url, reply.type, reply.body);
    url = new URL(reply.next, url);
  }
  throw new Error("跳转太多次");
}

async function get(url: URL, signal: AbortSignal, { resolve, allow = [] }: ReadOptions): Promise<{ next?: string; type: string; body: Buffer }> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("只读 http 和 https 网页");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [host] : await (resolve ?? (async name => (await dnsLookup(name, { all: true })).map(item => item.address)))(host);
  if (!found.length) throw new Error("查不到这个网站的地址");
  if (!found.every(ip => isPublic(ip) || allow.includes(ip))) throw new Error("这个地址在本机或内网，不读");
  const ip = found[0];
  return await new Promise((yes, no) => {
    const request = (url.protocol === "https:" ? https : http).request(url, {
      signal, headers: { "user-agent": "Mozilla/5.0 (compatible; reader)", accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.1", "accept-encoding": "identity" },
      lookup: (_host: string, wants: { all?: boolean }, done: (error: Error | null, address: unknown, family?: number) => void) => wants.all ? done(null, [{ address: ip, family: isIP(ip) }]) : done(null, ip, isIP(ip)),
    } as https.RequestOptions, response => {
      const type = response.headers["content-type"] ?? "";
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) { response.destroy(); yes({ next: response.headers.location, type, body: Buffer.alloc(0) }); return; }
      if (status !== 200) { response.destroy(); no(new Error(`网站回了 ${status}`)); return; }
      if (!/^(text\/|application\/(json|xhtml|xml|rss|atom))/i.test(type)) { response.destroy(); no(new Error(`不是文字网页：${type || "没写类型"}`)); return; }
      const parts: Buffer[] = [];
      let size = 0;
      const end = () => yes({ type, body: Buffer.concat(parts) });
      response.on("data", (part: Buffer) => { parts.push(part); size += part.length; if (size > MAX_BYTES) { response.destroy(); end(); } });
      response.on("end", end);
      response.on("error", no);
    });
    request.on("error", no);
    request.end();
  });
}

async function toText(url: URL, type: string, body: Buffer): Promise<string> {
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString("latin1"))?.[1] ?? "utf-8";
  let text: string;
  try { text = new TextDecoder(charset).decode(body); } catch { text = new TextDecoder().decode(body); }
  if (/html/i.test(type)) {
    const drop = await new HTMLRewriter().on("script,style,noscript,svg,template,iframe", { element: element => { element.remove(); } })
      .on("p,div,li,tr,br,h1,h2,h3,h4,h5,h6,section,article,title", { element: element => { element.after("\n"); } }).transform(new Response(text)).text();
    text = drop.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (_, name: string) => ({ nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", apos: "'" })[name] ?? " ").replace(/&#(\d+);/g, (whole, code: string) => Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : whole);
  }
  const clean = text.replace(/[^\S\n]+/g, " ").replace(/ *\n\s*/g, "\n").trim();
  return `${url.href}\n${clean.slice(0, MAX_TEXT)}${clean.length > MAX_TEXT ? "\n（太长，后面没读）" : ""}`;
}
