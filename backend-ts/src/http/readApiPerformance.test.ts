import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import { listPiActions, listPiActionEvents, type PiAction, type PiActionEvent } from "../db/repositories/pi/actions.ts";
import { seedReadApiDatabase } from "../testing/readApiFixture.ts";
import { createDefaultRouter } from "./server.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });
function root() { const path = mkdtempSync(join(tmpdir(), "read-api-performance-")); roots.push(path); return path; }
function counted(database: RunnerDatabase) {
  let calls = 0;
  const sqlite = new Proxy(database.sqlite, { get(target, key) {
    const method = Reflect.get(target, key, target);
    if (key !== "query" && key !== "prepare") return typeof method === "function" ? method.bind(target) : method;
    return (...args: unknown[]) => new Proxy(method.apply(target, args), { get(statement, operation) {
      const fn = Reflect.get(statement, operation, statement);
      if (typeof fn !== "function") return fn;
      return (...values: unknown[]) => {
        if (["get", "all", "values", "iterate", "run"].includes(String(operation))) calls++;
        return fn.apply(statement, values);
      };
    } });
  } });
  return { database: { ...database, sqlite }, reset: () => { calls = 0; }, calls: () => calls };
}

test("read APIs batch SQL across tenfold data growth, including all Actions linked to one Work", async () => {
  const counts: number[][] = [];
  for (const size of [40, 400]) {
    const db = await seedReadApiDatabase(root(), size, 128, size);
    try {
      // Reproduce the Work audit N+1 with many distinct Actions, not just one Action per Work.
      db.sqlite.run("update pi_actions set issue_id=1");
      const counter = counted(db), router = createDefaultRouter({ database: counter.database });
      const paths = ["/api/system/delivery-effectiveness", "/api/works/xw%3Awork%3Aissues%3A1/timeline",
        "/api/evidence", "/api/pi/activity", "/api/pi/actions", "/api/pi/audit-events", "/api/pi/heartbeat-timeline",
        "/api/issues?projectId=read&status=done", "/api/command-center/inbox",
        "/api/command-center/summary?sections=attention&limit=25", "/api/app/feed"];
      const row: number[] = [];
      for (const path of paths) {
        counter.reset();
        const response = await router.handle(new Request(`http://localhost${path}`)); await response.arrayBuffer();
        expect(response.status).toBe(200); row.push(counter.calls());
      }
      counts.push(row);
    } finally { db.close(); }
  }
  console.log(`read SQL 40/400: ${JSON.stringify(counts)}`);
  for (let at = 0; at < counts[0]!.length; at++) {
    expect(counts[1]![at]!).toBeLessThan(70);
    // Delivery run IDs can cross one 500-ID batch boundary; no endpoint queries once per row.
    expect(counts[1]![at]! - counts[0]![at]!).toBeLessThanOrEqual(4);
    if (at >= 7) expect(counts[1]![at]!).toBe(counts[0]![at]!);
  }
}, 20_000);

test("PI HTTP pages keep exact record JSON and ascending order, with default/max bounds and before_id cursors", async () => {
  const db = await seedReadApiDatabase(root(), 1005);
  try {
    db.sqlite.run("update pi_actions set created_at='2026-11-06T00:00:02.000Z' where id='read-000003'");
    const router = createDefaultRouter({ database: db });
    for (const events of [false, true]) {
      const path = events ? "/api/pi/audit-events" : "/api/pi/actions";
      const all: Array<PiAction | PiActionEvent> = events ? listPiActionEvents(db) : listPiActions(db);
      const request = async (query = "") => {
        const response = await router.handle(new Request(`http://localhost${path}${query}`));
        expect(response.status).toBe(200); return await response.json() as typeof all;
      };
      const first = await request(); expect(first).toEqual(all.slice(-200));
      const cursor = first[0]!.id, before = all.findIndex((row) => row.id === cursor);
      const second = await request(`?before_id=${encodeURIComponent(cursor)}&limit=200`);
      expect(second).toEqual(all.slice(Math.max(0, before - 200), before));
      expect(await request("?limit=9999")).toEqual(all.slice(-1000));
      expect(await request("?issue_id=1&limit=1000")).toEqual(all.filter((row) => row.issue_id === 1));
      for (const invalid of ["0", "-1", "1.5", "NaN"]) {
        expect((await router.handle(new Request(`http://localhost${path}?limit=${invalid}`))).status).toBe(400);
      }
    }
    expect((await router.handle(new Request("http://localhost/api/pi/audit-events?before_id=invalid"))).status).toBe(400);
  } finally { db.close(); }
}, 20_000);
