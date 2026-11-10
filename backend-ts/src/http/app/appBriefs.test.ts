import { expect, test } from "bun:test";
import { autonomyFixture } from "../pi/piInboxAutonomy.testFixture.ts";
import { createBrief, getBrief, markBriefRead } from "../../pi/briefs/briefs.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { checkAppContract } from "../../app/appContract.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { createRequestHandler } from "../server.ts";

const setup = autonomyFixture("xuanwu-app-briefs-");
const write = async () => ""; // Deterministic facts; no model or external delivery.

test("only the newest brief is projected, reading it does not reveal older unread history", async () => {
  const f = await setup();
  const now = new Date("2026-11-09T08:30:00Z");
  const older = await createBrief(f.db, { kind: "morning", now, write, deliver: false });
  const latest = await createBrief(f.db, { kind: "manual", now, write, deliver: false });
  let page = projectAppFeed(f.db).page;
  expect(checkAppContract("app.feed_page.v1", page)).toEqual([]);
  expect(page.items.filter(i => i.type === "brief")).toEqual([{
    type: "brief", id: `brief:${latest.id}`, brief_id: latest.id, kind: "manual", body: latest.body, read_at: "", at: latest.created_at
  }]);
  expect(page.items.some(i => i.type === "message" && i.id.startsWith("brief:"))).toBe(false);
  markBriefRead(f.db, latest.id);
  expect(getBrief(f.db, older.id)?.read_at).toBe("");
  expect(projectAppFeed(f.db).page.items.filter(i => i.type === "brief")).toEqual([]);
  const next = await createBrief(f.db, { kind: "evening", now: new Date("2026-11-09T18:00:00Z"), write, deliver: false });
  page = projectAppFeed(f.db).page;
  expect(page.items.filter(i => i.type === "brief").map(i => i.id)).toEqual([`brief:${next.id}`]);
});

test("paired app marks read idempotently; invalid, missing, revoked and non-user requests match existing boundaries", async () => {
  const f = await setup();
  const brief = await createBrief(f.db, { kind: "morning", write, deliver: false });
  const phone = createDeviceToken(f.db, "phone");
  const hook = createDeviceToken(f.db, "hook", "agent_report");
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const call = (path: string, token = phone.token, headers = {}) => handle(new Request(`http://localhost${path}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, ...headers }
  }));
  const path = `/api/app/briefs/${brief.id}/read`;
  expect((await call(path, "bad-token")).status).toBe(401);
  expect((await call(path, hook.token)).status).toBe(403);
  expect((await call(path, phone.token, { "x-xuanwu-managed-execution": "1" })).status).toBe(403);
  expect((await call(`/api/pi/briefs/${brief.id}/read`)).status).toBe(403);
  for (const id of ["0", "-1", "abc", "1.5"]) expect((await call(`/api/app/briefs/${id}/read`)).status).toBe(400);
  expect((await call("/api/app/briefs/999999/read")).status).toBe(404);
  expect((await call(path)).status).toBe(200);
  const firstReadAt = getBrief(f.db, brief.id)!.read_at;
  expect(firstReadAt).not.toBe("");
  expect((await f.call("/api/pi/briefs?limit=1")).body.briefs[0]).toMatchObject({ id: brief.id, read_at: firstReadAt });
  expect((await call(path)).status).toBe(200);
  expect(getBrief(f.db, brief.id)!.read_at).toBe(firstReadAt);
  expect((await f.call(`/api/pi/briefs/${brief.id}/read`, { method: "POST" })).status).toBe(200);
  expect(getBrief(f.db, brief.id)!.read_at).toBe(firstReadAt);
  f.db.sqlite.run("update app_devices set revoked_at=? where id=?", [firstReadAt, phone.device.id]);
  expect((await call(path)).status).toBe(401);
});

for (const client of ["app", "pi"]) test(`${client} marking read notifies Web and removes the brief from connected app feeds`, async () => {
  const f = await setup();
  const brief = await createBrief(f.db, { kind: "manual", write, deliver: false });
  const events: string[] = [];
  const stop = f.bus.observe(event => events.push(event.type));
  const initial = await f.call("/api/app/feed");
  expect(initial.body.items.some((item: { id: string }) => item.id === `brief:${brief.id}`)).toBe(true);
  const abort = new AbortController();
  const response = await f.router.handle(new Request("http://localhost/api/app/events", { signal: abort.signal }));
  const reader = response.body!.getReader();
  try {
    await reader.read(); // connection
    await reader.read(); // initial status / feed snapshot
    expect((await f.call(`/api/${client}/briefs/${brief.id}/read`, { method: "POST" })).status).toBe(200);
    expect(events).toContain("app.feed_changed");
    expect((await f.call("/api/pi/briefs?limit=1")).body.briefs[0].read_at).not.toBe("");
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain(`"type":"feed.remove","id":"brief:${brief.id}"`);
    expect(projectAppFeed(f.db).page.items.some(i => i.id === `brief:${brief.id}`)).toBe(false);
  } finally {
    stop();
    abort.abort();
    await reader.cancel();
  }
});
