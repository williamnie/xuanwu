import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { atHour, dayKey, MINUTE, parseTime, weekday } from "../../clock.ts";
import type { BrainSource } from "../../model.ts";
import type { Host, Package } from "../../package.ts";
import { Refused } from "../../turn.ts";
import type { Projects } from "../projects/book.ts";
import type { Site } from "../remote/remote.ts";
import type { DailySession } from "../sessions.ts";
import { type Desk, type Fact, facts, projectOf } from "./facts.ts";
import { type Trial, trials } from "../../trials.ts";
import { readable, record, reportOf, summarize, type Digest, type Entry, type Report } from "./report.ts";
import { brief, clean } from "./privacy.ts";

interface Options {
  dir: string; now(): number; core(): Desk; brain: BrainSource;
  home?(machine: string): string | undefined; sites(): Site[]; projects(): Projects | undefined;
}
export interface DailyView { days: string[]; revision: number }
export interface DailyPage { day: string; report: Report; /** 玄武写了没发、主人自己回了的。老版本不给。 */ drafts?: Trial[]; groups: Array<{ project: string; lines: string[] }> }
const valid = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && parseTime(day + " 00:00") !== undefined;
export function dailyPackage(o: Options) {
  mkdirSync(o.dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(o.dir, "daily.db"), { create: true });
  db.run("create table if not exists entries(day text, item text, fingerprint text, project text, line text, primary key(day,item))");
  // 摘要是可重建的缓存，原有 entries 仍能单独读，不迁移也不覆盖旧记录。
  db.run("create table if not exists digests(day text primary key, body text)");
  // 旧版 SQL NULL 是空摘要，升级后允许补写。新结果用 JSON 存，无法安全归纳时记为 JSON null，避免每次启动反复计费。
  const cached = db.query("select body from digests where day=? and body is not null");
  const days = () => (db.query("select distinct day from entries order by day desc").all() as { day: string }[]).map(row => row.day);
  const revision = db.query("select coalesce(max(rowid),0)+(select coalesce(max(rowid),0) from digests) n from entries");
  const view = (): DailyView => ({ days: days(), revision: (revision.get() as { n: number }).n });
  function entries(day: string) {
    return (db.query("select item,project,line from entries where day=? order by project,rowid").all(day) as Entry[])
      .map(row => ({ ...row, line: readable(row.line) }));
  }
  function show(day: string): DailyPage {
    if (!valid(day)) throw new Refused("请写年月日，例如 2026-12-23");
    const rows = entries(day);
    const groups = Array.from(Map.groupBy(rows, row => row.project), ([project, list]) => ({ project, lines: list.map(row => row.line) }));
    const saved = cached.get(day) as { body: string | null } | null;
    const digest = saved?.body ? (JSON.parse(saved.body) as Digest | null) ?? undefined : undefined;
    const from = parseTime(day + " 00:00")!;
    return { day, groups, report: reportOf(rows, digest), drafts: trials(o.core(), from, atHour(from, 0, 1)) };
  }

  const cut = new AbortController();
  let host: Host | undefined, busy: Promise<void> | undefined, next = 0, checked = "";
  const through = new Map<string, { phase: string; midnight: number }>();
  async function collect(now: number) {
    // 晚上先写一次。过午夜再收齐最后一小时，按同一个来源替换，不会多一行。
    const today = atHour(now, 0), tonight = now >= atHour(now, 23);
    const end = tonight ? now + 1 : today;
    const phase = `${today}:${tonight}`;
    const sites = o.sites().filter(site => through.get(site.name)?.phase !== phase);
    if (phase === checked && !sites.length) return;
    const bounds = Array.from({ length: 8 }, (_, i) => atHour(now, 0, i - 7));
    if (tonight) bounds.push(end);
    const replies = await Promise.all(sites.map(async site => {
      const ranges = bounds.filter(at => at >= (through.get(site.name)?.midnight ?? 0));
      const rows = await site.ask({ do: "daily", bounds: ranges }).catch(() => null);
      return { name: site.name, rows: Array.isArray(rows) ? rows as DailySession[] : null };
    }));
    if (cut.signal.aborted) return;
    const projects = o.projects();
    const items = facts(o.core(), projects, bounds[0], end, o.home);
    for (const { name, rows } of replies) for (const row of rows ?? []) {
      if (!bounds.includes(row.start) || row.start >= end || !row.request) continue;
      items.push({ at: row.start, key: `session:${name}:${row.agent}:${row.id}`, source: row.agent === "codex" ? "Codex" : "Claude",
        project: projectOf(projects, name, row.cwd), request: row.request, result: row.result });
    }
    const seen = db.query("select fingerprint from entries where day=? and item=?");
    const previous = db.query("select fingerprint from entries where item=? order by day desc limit 1");
    const save = db.query("insert or replace into entries(day,item,fingerprint,project,line) values(?,?,?,?,?)");
    let retry = false;
    for (const [day, all] of Map.groupBy(items, row => dayKey(row.at))) {
      const material: Fact[] = [];
      const changes = [...new Map(all.map(row => [row.key, row])).values()].flatMap(row => {
        const item = { ...row, project: clean(row.project), request: clean(row.request).slice(0, 600), result: brief(clean(row.result), 1600) };
        // 待办原样保存也会刷新 updated_at。只比同一件待办的内容，跨日和重启都不重记。
        const todo = item.key.startsWith("todo:");
        const prior = todo ? previous.get(item.key) : seen.get(day, item.key);
        const fingerprint = new Bun.CryptoHasher("sha256").update(JSON.stringify(todo ? { ...item, at: 0 } : item)).digest("hex");
        const same = (prior as { fingerprint: string } | null)?.fingerprint === fingerprint;
        if (!same || !todo || seen.get(day, item.key)) material.push(item);
        return same ? [] : [{ ...item, fingerprint }];
      });
      if (!material.length || (!changes.length && cached.get(day))) continue;
      let digest: Digest | undefined, failed = false;
      try { digest = await summarize(o.brain, material, cut.signal); }
      catch { failed = retry = true; }
      if (cut.signal.aborted) return;
      // 迟到的机器只带来增量。先前已归档但本轮没再读取的内容，只在本地补入，不重发给模型。
      if (digest) {
        const keys = new Set(material.map(row => row.key));
        const other = entries(day).filter(row => !keys.has(row.item));
        if (other.length) {
          const earlier = reportOf(other);
          digest.progress.push(...earlier.progress);
          digest.pending.push(...earlier.pending.filter(row => !row.text.startsWith("未完成，")));
        }
      }
      db.transaction(() => {
        for (const row of changes) save.run(day, row.key, row.fingerprint, row.project, record(row));
        if (failed) db.query("delete from digests where day=?").run(day);
        else db.query("insert or replace into digests(day,body) values(?,?)").run(day, JSON.stringify(digest ?? null));
      })();
      host?.changed();
    }
    if (retry) throw new Error("稍后再补日报摘要");
    checked = phase;
    for (const { name, rows } of replies) if (rows) through.set(name, { phase, midnight: today });
  }
  return {
    id: "diary",
    open(given: Host) { host = given; },
    tick(): Promise<void> {
      if (busy) return busy;
      const now = o.now();
      if (cut.signal.aborted || now < next) return Promise.resolve();
      next = now + MINUTE;
      return busy = collect(now).catch(() => {
        if (!cut.signal.aborted) console.warn("[core] 日报没写完，五分钟后再试");
        next = o.now() + 5 * MINUTE;
      }).finally(() => { busy = undefined; });
    },
    close() { if (!cut.signal.aborted) { cut.abort(); db.close(); } },
    page: { name: "日报", view, show, async press() { throw new Refused("日报只能看"); } },
    actions: [{
      name: "look_daily", level: "look", mainOnly: true, description: "按日期查主人和玄武的日报，回答周几做了什么、写周报时用。里面还有玄武写的回话和主人自己发的对照，看它写得像不像主人、该怎么改时也用。from 是开始日期，to 是结束日期（含），都写 YYYY-MM-DD。不写 to 只查一天。",
      params: Type.Object({ from: Type.String(), to: Type.Optional(Type.String()) }),
      preview: ({ from, to }) => `看 ${from}${to ? " 到 " + to : ""} 的日报`,
      async run({ from, to = from }: { from: string; to?: string }, _id: string) {
        if (!valid(from) || !valid(to) || from > to) return { ok: false, text: "请按先后写日期，例如 2026-12-23" };
        const pages = days().filter(day => day >= from && day <= to).reverse().map(day => {
          const { groups, report, drafts = [] } = show(day);
          return [
            `${day} ${weekday(parseTime(day + " 12:00")!)}`, report.title, report.lead,
            ...report.progress.map(p => `${p.label} · ${p.text}`),
            ...report.routine.map(p => `日常 · ${p.text}`),
            ...report.pending.map(p => `待确认 · ${p.label} ${p.text}`),
            ...groups.flatMap(group => [group.project, ...group.lines.map(line => "- " + line)]),
            ...drafts.map(one => `回话对照 · ${one.who}问：${one.asked}\n  玄武写的：${one.draft}\n  主人发的：${one.real}`),
          ].filter(Boolean).join("\n");
        });
        return { ok: true, text: pages.join("\n\n") || "这段时间没有日报" };
      },
    }],
  } satisfies Package;
}
