import { expect, test } from "bun:test";
import { type FauxResponseStep, fauxAssistantMessage as say, fauxToolCall as call, getCurrentTools } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { researchPackage } from "./research.ts";
import { type Hit, readablePage, sourceOf, type WebSource } from "./web.ts";

/** 第 2 步考题：上网调研的子 agent。它只有搜网页、读网页两个工具，背后用谁来搜随时能换。 */
const uses = (...calls: ReturnType<typeof call>[]) => say(calls, { stopReason: "toolUse" });
const hit: Hit = { title: "天气", url: "https://weather.example/la", snippet: "晴，12 度" };
const soon = () => Bun.sleep(60);
async function lab(steps: FauxResponseStep[], source: Partial<WebSource> = {}, wait?: { total: number; each: number }) {
  const { brain } = await fauxBrain(steps);
  const asked: string[] = [];
  const web: WebSource = { id: "假的", search: async query => { asked.push(query); return [hit]; }, ...source };
  const worker = researchPackage({ brain, source: () => web, read: async url => `读了 ${url}`, wait }).workers![0];
  return { asked, run(task: string) {
    const got: { done?: [boolean, string]; progress: string[] } = { progress: [] };
    return { got, ...worker.start({ id: "J1", task, progress: text => { got.progress.push(text); }, finish: (ok, text) => { got.done = [ok, text]; } }) };
  } };
}

test("只拿到交代单，只有搜网页和读网页；搜到的交给它，结果交回来", async () => {
  let first: any, last = "";
  const { run, asked } = await lab([
    context => { first = context; return uses(call("web_search", { query: "洛杉矶天气" })); },
    context => { last = JSON.stringify(context.messages); return uses(call("read_page", { url: hit.url })); },
    say("晴，12 度。来源 https://weather.example/la"),
  ]);
  const job = run("查洛杉矶今天的天气");
  await soon();
  expect(getCurrentTools(first.messages).map(tool => tool.name).sort()).toEqual(["read_page", "web_search"]);
  expect(JSON.stringify(first.messages)).toContain("查洛杉矶今天的天气");
  expect(first.messages.map((message: any) => message.role)).toEqual(["system", "user"]);
  expect(asked).toEqual(["洛杉矶天气"]);
  expect(last).toContain("https://weather.example/la");
  expect(job.got.done).toEqual([true, "晴，12 度。来源 https://weather.example/la"]);
});

test("叫停马上断开，之后的结果不算", async () => {
  let cut = false;
  const { run } = await lab([uses(call("web_search", { query: "新闻" })), say("查到了")], {
    search: (_query, signal) => new Promise((_, no) => signal.addEventListener("abort", () => { cut = true; no(new Error("断了")); })),
  });
  const job = run("查新闻");
  await soon();
  expect(await job.stop()).toBe(0);
  await soon();
  expect(cut).toBe(true);
  expect(job.got.done).toBeUndefined();
});

test("搜索出错它看得到，能照实说；空答案算没查成", async () => {
  let seen = "";
  const { run } = await lab([uses(call("web_search", { query: "x" })), context => { seen = JSON.stringify(context.messages); return say("  "); }], { search: async () => { throw new Error("额度用完了"); } });
  const job = run("查 x");
  await soon();
  expect(seen).toContain("额度用完了");
  expect(job.got.done?.[0]).toBe(false);
});

test("时间到了就不再搜，用手里的资料写结果；一次搜太久也不干等", async () => {
  const seen: string[] = [];
  const again = (context: any) => { seen.push(JSON.stringify(context.messages.at(-1))); return uses(call("web_search", { query: "再搜" })); };
  const { run, asked } = await lab([again, again, context => { seen.push(JSON.stringify(context.messages.at(-1))); return say("只查到这些"); }], { search: () => new Promise(() => undefined) }, { total: 40, each: 30 });
  const job = run("查新闻");
  await Bun.sleep(200);
  expect(seen[1]).toContain("太久");
  expect(seen.at(-1)).toMatch(/太久|时间到了/);
  expect(asked.length).toBe(0);
  expect(job.got.done).toEqual([true, "只查到这些"]);
});

test("同时最多查两件，第三件排队；排队时叫停就不会开始", async () => {
  const release: Array<(hits: Hit[]) => void> = [];
  const asked: string[] = [];
  const { run } = await lab(Array.from({ length: 8 }, () => (context: any) => JSON.stringify(context.messages).includes("toolResult") ? say("好了") : uses(call("web_search", { query: "q" }))), {
    search: query => { asked.push(query); return new Promise(yes => release.push(yes)); },
  });
  const jobs = [run("一"), run("二"), run("三"), run("四")];
  await soon();
  expect(asked.length).toBe(2);
  expect(jobs[2].got.progress.at(-1)).toContain("排队");
  await jobs[2].stop();
  release[0]([hit]);
  await soon();
  expect(asked.length).toBe(3);
  expect(jobs[2].got.done).toBeUndefined();
  release[1]([hit]); release[2]([hit]);
  await soon();
  expect([jobs[0], jobs[1], jobs[3]].map(job => job.got.done?.[0])).toEqual([true, true, true]);
});

test("用谁来搜只看设置：不填用 Codex，填了 Tavily、Brave 就换；缺密钥当场说清楚", async () => {
  const { brain } = await fauxBrain();
  expect(sourceOf({}, brain).id).toBe("codex");
  expect(sourceOf({ provider: "brave", apiKey: "k" }, brain).id).toBe("brave");
  expect(sourceOf({ provider: "searxng", endpoint: "http://127.0.0.1:8080" }, brain).id).toBe("searxng");
  expect(() => sourceOf({ provider: "tavily" }, brain)).toThrow("密钥");
  expect(() => sourceOf({ provider: "没有的" }, brain)).toThrow("没有的");
});

test("换成接口搜索：真的发给那一家，密钥不进结果", async () => {
  let key: string | null = "";
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => { key = request.headers.get("x-subscription-token"); return Response.json({ web: { results: [{ title: "甲", url: "https://a.example", description: "乙" }] } }); } });
  try {
    const { brain } = await fauxBrain();
    const hits = await sourceOf({ provider: "brave", apiKey: "secret-key", endpoint: `http://127.0.0.1:${server.port}/` }, brain).search("词", new AbortController().signal);
    expect(key).toBe("secret-key");
    expect(hits).toEqual([{ title: "甲", url: "https://a.example", snippet: "乙" }]);
  } finally { void server.stop(true); }
});

test("读网页：只许公网。本机、内网、指到内网的域名、跳转到内网、别的协议都不读", async () => {
  const signal = new AbortController().signal;
  for (const url of ["http://127.0.0.1:3008/", "http://localhost/", "http://192.168.50.243:3008/", "http://10.0.0.1/", "http://169.254.169.254/latest", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://0.0.0.0/", "http://2130706433/", "file:///etc/passwd", "ftp://a.example/"])
    await expect(readablePage(url, signal)).rejects.toThrow();
  await expect(readablePage("https://inside.example/", signal, { resolve: async () => ["192.168.1.2"] })).rejects.toThrow("内网");
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => new URL(request.url).pathname === "/jump"
    ? new Response(null, { status: 302, headers: { location: "http://192.168.50.243:3008/" } })
    : new Response("<html><head><title>标题</title><script>bad()</script><style>x{}</style></head><body><p>正文&amp;一</p><p>第二段</p></body></html>", { headers: { "content-type": "text/html; charset=utf-8" } }) });
  try {
    const local = { allow: ["127.0.0.1"] };
    const text = await readablePage(`http://127.0.0.1:${server.port}/`, signal, local);
    expect(text).toContain("正文&一");
    expect(text).toContain("第二段");
    expect(text).not.toContain("bad()");
    await expect(readablePage(`http://127.0.0.1:${server.port}/jump`, signal, local)).rejects.toThrow("内网");
  } finally { void server.stop(true); }
});

test("读网页：代理把域名解析成 198.18 的占位地址时，另查真实地址来核对，连的也是真实地址", async () => {
  const signal = new AbortController().signal;
  const fake = async () => ["198.18.9.102"];
  await expect(readablePage("https://inside.example/", signal, { resolve: fake, real: async () => ["192.168.1.2"] })).rejects.toThrow("内网");
  await expect(readablePage("https://nowhere.example/", signal, { resolve: fake, real: async () => [] })).rejects.toThrow();
  await expect(readablePage("http://198.18.9.102/", signal, { real: async () => ["93.184.215.14"] })).rejects.toThrow("内网");
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: request => new Response(`来的是 ${new URL(request.url).hostname}`, { headers: { "content-type": "text/plain; charset=utf-8" } }) });
  try {
    const text = await readablePage(`http://site.example:${server.port}/`, signal, { resolve: fake, real: async () => ["127.0.0.1"], allow: ["127.0.0.1"] });
    expect(text).toContain("来的是 site.example");
  } finally { void server.stop(true); }
});

test("它知道现在是几号几点，每件活都按开工的时候算", async () => {
  let first: any;
  const { run } = await lab([context => { first = context; return say("好"); }]);
  run("查今天的新闻");
  await soon();
  const now = new Date(), two = (n: number) => String(n).padStart(2, "0");
  expect(JSON.stringify(first.messages[0])).toContain(`${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`);
});
