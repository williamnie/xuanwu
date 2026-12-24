import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FEED, QUOTA } from "./exam/feed.ts";

const RUNS = Number(process.env.KILL_RUNS ?? 2);
const KILLS = Number(process.env.KILLS ?? 12);

/** 起来、等它报到、随机过一会儿 kill -9，反复若干次，最后让它跑完，再对账。 */
async function massacre(): Promise<{ kills: number }> {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-kill-"));
  const origin = String(Date.now());
  const spawn = () => Bun.spawn([process.execPath, join(import.meta.dir, "exam/victim.ts"), dir, origin], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
  let kills = 0;
  try {
    for (let i = 0; i < KILLS && !existsSync(join(dir, "finished")); i++) {
      const child = spawn();
      await child.stdout.getReader().read();
      await Bun.sleep(Math.random() * 160);
      child.kill(9);
      await child.exited;
      kills++;
    }
    const last = spawn();
    const timer = setTimeout(() => last.kill(9), 40_000);
    const code = await last.exited;
    clearTimeout(timer);
    if (code !== 0) throw new Error(`没能跑完：${code} ${await new Response(last.stderr).text()}`);

    const db = new Database(join(dir, "xuanwu.db"));
    const all = (sql: string) => db.query(sql).all() as any[];
    // 信箱不丢：每封都收到一次、办完了。
    expect(all("select key, state from inbox where key like 'm%' order by id").sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)))).toEqual(FEED.map(item => ({ key: item.key, state: "done" })));
    // 动作不重复：外面真的发生过的，每一件都只有一次；该发的都发了，或者照实记着没发。
    const effects = readFileSync(join(dir, "world.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const names = effects.map(e => JSON.stringify([e.action, e.args]));
    expect(new Set(names).size).toBe(names.length);
    expect(all("select action, count(*) n from journal where kind='start' group by action having n>1")).toEqual([]);
    const done = all("select args from grants where kind='once' and state='done'").length;
    expect(done).toBe(effects.length);
    const sends = all("select state from grants where kind='once' and action='send_message'").map(r => r.state);
    expect(sends.length).toBe(FEED.filter(item => item.body.startsWith("给")).length);
    for (const state of sends) expect(["done", "late", "failed"]).toContain(state);
    // 待办不重复。
    expect(all("select title, count(*) n from todos group by title having n>1")).toEqual([]);
    // 额度不多用。
    const paid = effects.filter(e => e.action === "pay").reduce((sum, e) => sum + e.args.amount, 0);
    expect(paid).toBeLessThanOrEqual(QUOTA);
    expect(paid).toBeGreaterThan(0);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
  return { kills };
}

test(`随机杀进程：${RUNS} 轮，每轮最多 ${KILLS} 次`, async () => {
  const results = await Promise.all(Array.from({ length: RUNS }, massacre));
  expect(results.reduce((sum, r) => sum + r.kills, 0)).toBeGreaterThan(RUNS * 3);
}, 90_000);
