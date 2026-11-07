/**
 * 读接口性能剖析：在数据库「副本」上逐个调用所有 GET 接口，统计耗时和每个接口执行的 SQL。
 *
 *   bun scripts/profile-read-api.ts --state <只含 runner.db 副本的目录> [--runs 5] [--top 40] [--read-db 1] [--json out.json]
 *
 * 只装配路由（createDefaultRouter({ database })），不启动 Runner / Supervisor / 连接器 / 推送，
 * 只发送 GET 请求。仍会执行迁移、可能写入少量访问记录，所以绝不要指向线上 state 目录。
 */
import { Database } from "bun:sqlite";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openDatabase } from "../src/db/database.ts";
import { createDefaultRouter } from "../src/http/server.ts";
import { routeTable } from "../src/http/router.ts";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const stateDir = resolve(args.get("state") ?? "");
if (!args.get("state") || !existsSync(join(stateDir, "runner.db"))) throw new Error("--state 必须指向包含 runner.db 副本的目录");
if (stateDir.includes("xuanwu-bun-live")) throw new Error("拒绝在线上 state 目录运行，请先用 sqlite3 .backup 复制一份");
const runs = Number(args.get("runs") ?? 5), top = Number(args.get("top") ?? 40);
delete process.env.XUANWU_FCM_SERVICE_ACCOUNT_FILE;

// ---- SQL 计时：包装 Database 的 query / prepare / run ----
type SqlStat = { count: number; ms: number };
let current: Map<string, SqlStat> | undefined;
const record = (sql: string, ms: number) => {
  if (!current) return;
  const key = sql.replace(/\s+/g, " ").trim().slice(0, 220);
  const stat = current.get(key) ?? { count: 0, ms: 0 };
  stat.count++; stat.ms += ms; current.set(key, stat);
};
const timed = <T extends object>(statement: T, sql: string): T => new Proxy(statement, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver);
    if (typeof value !== "function" || !["all", "get", "run", "values", "iterate"].includes(String(prop))) {
      return typeof value === "function" ? value.bind(target) : value;
    }
    return (...callArgs: unknown[]) => {
      const start = performance.now();
      try { return value.apply(target, callArgs); } finally { record(sql, performance.now() - start); }
    };
  }
});
const proto = Database.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const name of ["query", "prepare"]) {
  const original = proto[name]!;
  proto[name] = function (this: unknown, sql: unknown, ...rest: unknown[]) {
    return timed(original.call(this, sql, ...rest) as object, String(sql));
  };
}
const originalRun = proto.run!;
proto.run = function (this: unknown, sql: unknown, ...rest: unknown[]) {
  const start = performance.now();
  try { return originalRun.call(this, sql, ...rest); } finally { record(String(sql), performance.now() - start); }
};

// ---- 装配路由并挑选真实 ID ----
const database = await openDatabase({ stateDir });
// --read-db 1：像线上 Core 一样另开只读连接给读接口（core.startup.ts 的 readDatabase）。
const readDatabase = args.get("read-db") === "1" ? await openDatabase({ readonlyImportPath: database.path }) : undefined;
const router = createDefaultRouter({ database, readDatabase });
const one = (sql: string) => {
  try { return String(Object.values(database.sqlite.query(sql).get() as Record<string, unknown> ?? {})[0] ?? ""); } catch { return ""; }
};
const issue = one("select id from issues where status='done' order by id desc limit 1");
const run = one("select id from issue_runs order by started_at desc limit 1");
const ids: Record<string, string> = {
  "/api/issues": issue,
  "/api/works": issue ? `xw:work:issues:${issue}` : "",
  "/api/runs": run ? `xw:run:issue_runs:${run}` : "",
  "/api/app/runs": run ? `xw:run:issue_runs:${run}` : "",
  "/api/projects": one("select id from projects order by sort_order limit 1"),
  "/api/pi/conversations": one("select id from pi_conversations order by updated_at desc limit 1"),
  "/api/pi/actions": one("select id from pi_actions order by updated_at desc limit 1"),
  "/api/pi/action-proposals": one("select id from pi_action_proposals order by updated_at desc limit 1"),
  "/api/command-center/attention": "",
};
const project = ids["/api/projects"];
// 网页常用的查询参数（不带参数会 400 的列表接口）
const QUERY: Record<string, string> = {
  "/api/issues": `?projectId=${encodeURIComponent(project ?? "")}&status=done`,
  "/api/command-center/summary": "?sections=active_work,attention,recent_deliveries,system_health&limit=25",
  "/api/events": "",
};
const SKIP = new Set(["/api/events", "/api/app/events"]); // SSE，单独评估

const targets: string[] = [];
for (const route of routeTable(router).filter((r) => r.method === "GET")) {
  if (SKIP.has(route.path) || route.path.endsWith("/events") && route.path.includes(":")) continue;
  const params = [...route.path.matchAll(/:([a-zA-Z_]+)/g)];
  if (params.length === 0) { targets.push(route.path + (QUERY[route.path] ?? "")); continue; }
  if (params.length > 1) continue;
  const prefix = route.path.slice(0, route.path.indexOf("/:"));
  const id = ids[prefix];
  if (id) targets.push(route.path.replace(/:[a-zA-Z_]+/, encodeURIComponent(id)));
}
targets.push(`/api/issues/${issue}/events?limit=500`);

// ---- 逐个测量 ----
type Result = { path: string; status: number; bytes: number; median_ms: number; max_ms: number; sql_calls: number; sql_ms: number; top_sql: Array<SqlStat & { sql: string }> };
const results: Result[] = [];
for (const path of targets) {
  const times: number[] = [];
  let status = 0, bytes = 0, sql = new Map<string, SqlStat>();
  for (let i = 0; i < runs; i++) {
    current = new Map();
    const start = performance.now();
    let response: Response;
    try {
      response = await router.handle(new Request(`http://127.0.0.1:3008${path}`, { signal: AbortSignal.timeout(30_000) }));
      const body = await response.arrayBuffer();
      status = response.status; bytes = body.byteLength;
    } catch (error) { status = -1; bytes = 0; console.error(path, error); }
    times.push(performance.now() - start);
    sql = current; current = undefined;
  }
  times.sort((a, b) => a - b);
  const stats = [...sql.entries()].map(([text, s]) => ({ sql: text, ...s }));
  results.push({
    path, status, bytes, median_ms: +times[Math.floor(times.length / 2)]!.toFixed(1), max_ms: +times.at(-1)!.toFixed(1),
    sql_calls: stats.reduce((n, s) => n + s.count, 0), sql_ms: +stats.reduce((n, s) => n + s.ms, 0).toFixed(1),
    top_sql: stats.sort((a, b) => b.ms - a.ms).slice(0, 5).map((s) => ({ ...s, ms: +s.ms.toFixed(1) }))
  });
}
results.sort((a, b) => b.median_ms - a.median_ms);

console.log(`endpoints=${results.length} runs=${runs}`);
console.log("median_ms\tmax_ms\tstatus\tKB\tsql_calls\tsql_ms\tpath");
for (const r of results.slice(0, top)) {
  console.log(`${r.median_ms}\t${r.max_ms}\t${r.status}\t${(r.bytes / 1024).toFixed(0)}\t${r.sql_calls}\t${r.sql_ms}\t${r.path}`);
}
console.log("\n# 最慢接口的 SQL（每个接口前 5 条，按耗时）");
for (const r of results.slice(0, 12)) {
  console.log(`\n${r.path}  (${r.median_ms}ms, ${r.sql_calls} 次 SQL)`);
  for (const s of r.top_sql) console.log(`  ${s.ms}ms x${s.count}  ${s.sql}`);
}
if (args.get("json")) writeFileSync(args.get("json")!, JSON.stringify(results, null, 2));
process.exit(0);
