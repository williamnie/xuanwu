import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { searchWeb, type WebSearchProvider } from "../../pi/tools/webSearch/client.ts";
import { stamp } from "../clock.ts";
import type { Brain } from "../model.ts";

export interface Hit { title: string; url: string; snippet: string }
/** 用谁来搜。换一家只换这里，子 agent 看到的工具不变。 */
export interface WebSource { id: string; search(query: string, signal: AbortSignal): Promise<Hit[]> }
export interface SearchSettings { provider?: string; endpoint?: string; apiKey?: string }

const LIMIT = 8;
const NEEDS_KEY = ["tavily", "brave"];
const NEEDS_ENDPOINT = ["searxng", "custom"];

export function sourceOf(settings: SearchSettings, brain: Brain): WebSource {
  const id = settings.provider || "codex";
  if (id === "codex") return codexSource(brain);
  if (![...NEEDS_KEY, ...NEEDS_ENDPOINT].includes(id)) throw new Error(`不认识的搜索：${id}`);
  if (NEEDS_KEY.includes(id) && !settings.apiKey) throw new Error(`用 ${id} 搜索要先填密钥`);
  if (NEEDS_ENDPOINT.includes(id) && !settings.endpoint) throw new Error(`用 ${id} 搜索要先填地址`);
  return { id, async search(query, signal) {
    const cut = new Promise<never>((_, no) => signal.addEventListener("abort", () => no(new Error("停了")), { once: true }));
    return await Promise.race([searchWeb({ provider: id as WebSearchProvider, endpoint: settings.endpoint, apiKey: settings.apiKey }, query, LIMIT), cut]);
  } };
}

/** 借 Codex 订阅自带的搜索，不用另外的密钥。只有接着 Codex 的时候能用。 */
function codexSource(brain: Brain): WebSource {
  return { id: "codex", async search(query, signal) {
    const message = await brain.runtime.streamSimple(brain.model, {
      systemPrompt: `现在是 ${stamp(Date.now())}。用网页搜索查用户给的词，只输出一个 JSON 数组，最多 ${LIMIT} 条，每条 {"title","url","snippet"}。
第一条的 title 写“搜到的答案”，snippet 写搜索直接给出的具体内容，数字、日期、单位都写全，url 写来源，没有就留空。后面几条是相关网页，snippet 摘原文和日期。只写搜到的，不用自己的知识补。搜不到就输出 []。`,
      messages: [{ role: "user", content: query, timestamp: Date.now() }],
    } as never, { reasoning: "low", signal, onPayload: (body: unknown) => ({ ...body as object, tools: [{ type: "web_search" }] }) }).result();
    if (message.stopReason !== "stop") throw new Error(message.errorMessage || "搜索断了");
    const text = message.content.filter(part => part.type === "text").map(part => part.text).join("");
    const list: unknown = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1) || "null");
    if (!Array.isArray(list)) throw new Error("搜索没有给出结果");
    return list.slice(0, LIMIT).map((item: Record<string, unknown>) => ({ title: String(item.title ?? ""), url: String(item.url ?? ""), snippet: String(item.snippet ?? "") }));
  } };
}

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
/** IPv6 只放行公网那一段，再去掉能包着 IPv4 地址的。 */
const outside6 = new BlockList();
outside6.addSubnet("2000::", 3, "ipv6");
const wrapped6 = new BlockList();
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) wrapped6.addSubnet(net, bits, "ipv6");
const isPublic = (ip: string) => isIP(ip) === 4 ? !inside.check(ip, "ipv4") : isIP(ip) === 6 && outside6.check(ip, "ipv6") && !wrapped6.check(ip, "ipv6");

/** 有的代理把所有域名都解析成这一段的占位地址，真实地址要另外查。 */
const placeholder = new BlockList();
placeholder.addSubnet("198.18.0.0", 15, "ipv4");
/** 绕开本机的域名解析，直接问公共解析服务。只在遇到占位地址时用。 */
async function realAddress(host: string, signal: AbortSignal): Promise<string[]> {
  const reply = await fetch(`https://1.1.1.1/dns-query?name=${encodeURIComponent(host)}&type=A`, { headers: { accept: "application/dns-json" }, signal, redirect: "error" });
  if (!reply.ok) throw new Error(`查不到真实地址：${reply.status}`);
  const { Answer = [] } = await reply.json() as { Answer?: Array<{ type: number; data: string }> };
  return Answer.filter(item => item.type === 1).map(item => item.data);
}

export interface ReadOptions { resolve?(host: string): Promise<string[]>; real?(host: string, signal: AbortSignal): Promise<string[]>; /** 只给测试用：放行的地址。 */ allow?: string[] }
const MAX_BYTES = 2_000_000;
const MAX_TEXT = 12_000;

/** 读一个公网网页的文字。每次跳转都重新核对，连的就是核对过的那个地址。不带任何登录。 */
export async function readablePage(address: string, signal: AbortSignal, options: ReadOptions = {}): Promise<string> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    const reply = await get(url, limit, options);
    if (!reply.next) return await toText(url, reply.type, reply.body);
    url = new URL(reply.next, url);
  }
  throw new Error("跳转太多次");
}

async function get(url: URL, signal: AbortSignal, { resolve, real = realAddress, allow = [] }: ReadOptions): Promise<{ next?: string; type: string; body: Buffer }> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("只读 http 和 https 网页");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let found = isIP(host) ? [host] : await (resolve ?? (async name => (await dnsLookup(name, { all: true })).map(item => item.address)))(host);
  if (!isIP(host) && found.some(ip => isIP(ip) === 4 && placeholder.check(ip, "ipv4"))) found = await real(host, signal);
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
