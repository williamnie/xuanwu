import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seedReadApiDatabase, insertRequired } from "../testing/readApiFixture.ts";
import { createDefaultRouter } from "../http/server.ts";
import type { AppFeedPage } from "./appContract.ts";
import { readFeedCardStates, type FeedCardState } from "./feedCardStates.ts";
const roots: string[] = [];
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }); });

test("feed batches Attention card-state hits/misses and observes snooze changes on the next GET", async () => {
  const root = mkdtempSync(join(tmpdir(), "feed-card-state-")); roots.push(root);
  const db = await seedReadApiDatabase(root, 4, 128, 4);
  try {
    const id = "action:gate-000001", router = createDefaultRouter({ database: db });
    const page = async () => {
      const response = await router.handle(new Request("http://localhost/api/app/feed"));
      expect(response.status).toBe(200); return await response.json() as AppFeedPage;
    };
    const original = await page(); expect(original.items.some((item) => item.id === id)).toBe(true);
    insertRequired(db, "app_card_state", { id, snoozed_until: "2099-01-01T00:00:00.000Z", updated_at: "2026-11-06T00:00:10.000Z" });
    expect((await page()).items.some((item) => item.id === id)).toBe(false);
    const states = readFeedCardStates(db, [id, "nonexistent", id]);
    expect(states.size).toBe(2); expect(states.get("nonexistent")).toBeNull();
    expect(states.get(id)).toEqual(db.sqlite.query<FeedCardState, [string]>("select * from app_card_state where id=?").get(id));
    db.sqlite.run("update app_card_state set snoozed_until='' where id=?", [id]);
    const refreshed = await page();
    expect(refreshed.items.find((item) => item.id === id)?.at).toBe("2026-11-06T00:00:10.000Z");
    expect(readFeedCardStates(db, [])).toEqual(new Map());
  } finally { db.close(); }
});
