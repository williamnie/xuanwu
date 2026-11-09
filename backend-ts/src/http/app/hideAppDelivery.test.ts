import { expect, test } from "bun:test";
import type { AppCard, AppFeedPage } from "../../app/appContract.ts";
import { recordHandoff } from "../../db/repositories/handoffs.ts";
import { seedMemoryExperience } from "../../pi/memory/memoryExperienceTestFixtures.ts";
import { autonomyFixture, BASE_URL } from "../pi/piInboxAutonomy.testFixture.ts";
import { createRequestHandler } from "../server.ts";
import { createDeviceToken } from "./deviceTokens.ts";

const setup = autonomyFixture("xuanwu-app-hide-delivery-");

test("paired phones share versioned delivery dismissal; Web and later revisions remain intact", async () => {
  const f = await setup();
  const fixture = seedMemoryExperience(f.db);
  f.db.sqlite.run("update issues set status='done' where id=?", [fixture.issueID]);
  f.db.sqlite.run("update issue_runs set status='succeeded' where id=?", [fixture.legacyRunID]);
  const at = new Date().toISOString();
  const handoff = { ...fixture.handoff.handoff, revision: 1, updated_at: at };
  recordHandoff(f.db, fixture.issueID, handoff, { source: "app-hide-test", recorded_at: at });
  const a = createDeviceToken(f.db, "first");
  const b = createDeviceToken(f.db, "second");
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const headers = (token: string) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
  const feed = async (token: string) => {
    const response = await handle(new Request(BASE_URL + "/api/app/feed", { headers: headers(token) }));
    const page = await response.json() as AppFeedPage;
    return page.items.flatMap(item => item.type === "card" ? [item.card] : []);
  };
  const card = (await feed(a.token)).find(card => card.subject_ref.id === handoff.id)!;
  expect(card).toMatchObject({ kind: "delivered", hide_delivery_revision: 1 });
  const path = BASE_URL + `/api/app/cards/${encodeURIComponent(card.id)}/hide`;
  const bodyFor = (c: AppCard) => ({ handoff_id: c.subject_ref.id, expected_updated_at: c.updated_at, expected_revision: c.hide_delivery_revision });
  const body = bodyFor(card);
  const hide = (token: string, data: unknown, extra = {}) => handle(new Request(path, {
    method: "POST", headers: { ...headers(token), ...extra }, body: JSON.stringify(data)
  }));
  expect((await hide("bad", body)).status).toBe(401);
  expect((await hide(hook.token, body)).status).toBe(403);
  expect((await hide(a.token, body, { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
  expect((await hide(a.token, { ...body, expected_revision: -1 })).status).toBe(400);
  expect((await hide(a.token, { ...body, handoff_id: "stale" })).status).toBe(409);
  expect((await hide(a.token, { ...body, expected_updated_at: "2025-01-01T00:00:00Z" })).status).toBe(409);

  const abort = new AbortController();
  const stream = await handle(new Request(BASE_URL + "/api/app/events", { headers: headers(b.token), signal: abort.signal }));
  const reader = stream.body!.getReader();
  try {
    await reader.read();
    await reader.read();
    expect((await Promise.all([hide(a.token, body), hide(b.token, body)])).map(r => r.status)).toEqual([200, 200]);
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain(JSON.stringify({ type: "feed.remove", id: card.id }));
    expect((await feed(b.token)).map(c => c.id)).not.toContain(card.id);
    const desktop = await f.call(`/api/handoffs/${encodeURIComponent(handoff.id)}`);
    expect(desktop.body).toMatchObject({ handoff: { id: handoff.id, revision: 1, status: "ready" } });
    // domain 允许同一毫秒内产生新 revision，不能只按 updated_at 比对。
    recordHandoff(f.db, fixture.issueID, { ...handoff, revision: 2, summary: "new evidence" }, { source: "app-hide-test", recorded_at: at });
    f.bus.publish({ type: "handoff.notification" });
    expect((await hide(a.token, body)).status).toBe(409);
    const upsert = new TextDecoder().decode((await reader.read()).value);
    expect(upsert).toContain('"type":"feed.upsert"');
    expect(upsert).toContain('"hide_delivery_revision":2');
    const next = (await feed(b.token)).find(c => c.id === card.id)!;
    expect(next).toMatchObject({ body: "new evidence", hide_delivery_revision: 2, updated_at: at });
    expect((await hide(b.token, bodyFor(next))).status).toBe(200);
    expect((await feed(a.token)).some(c => c.id === card.id)).toBe(false);
    f.db.sqlite.run("update app_devices set revoked_at=? where id=?", [at, a.device.id]);
    expect((await hide(a.token, bodyFor(next))).status).toBe(401);
  } finally {
    abort.abort();
    await reader.cancel();
  }
});
