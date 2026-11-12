import { expect, test } from "bun:test";
import { getInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import type { AppEvent } from "../../events/bus.ts";
import { autonomyFixture, audits } from "./piInboxAutonomy.testFixture.ts";

const setup = autonomyFixture("xuanwu-inbox-no-binding-");

test("PATCH rejects all binding fields atomically; tier changes retain audit and SSE", async () => {
  const f = await setup();
  const id = f.chats["group-x"]!;
  const path = `/api/pi/inbox/chats/${id}`;
  const events: AppEvent[] = [];
  f.bus.observe((event) => events.push(event));
  const tier = await f.call(path, { method: "PATCH", json: { tier: "triage" } });
  expect(tier.status).toBe(200);
  expect(tier.body).toMatchObject({ changed: ["tier"], tier_applies_to_future_only: true, chat: { tier: { effective: "triage", from: "chat" } } });
  for (const body of [
    { project_id: "demo-project" }, { project_id: null, tier: "" }, { project_id: "" }, { project_id: 7 },
    { project_binding: "none" }, { project_binding: "user_bound" }, { project_binding: null, tier: "excluded" }
  ]) {
    const rejected = await f.call(path, { method: "PATCH", json: body });
    expect(rejected.status).toBe(400);
    expect(JSON.stringify(rejected.body)).toContain("会话不再绑定项目");
    expect(getInboxChat(f.db, id)).toMatchObject({ tier_override: "triage", project_id: "", project_binding: "none" });
  }
  await f.call(path, { method: "PATCH", json: { tier: "" } });
  expect((await f.call(path, { method: "PATCH", json: { tier: "" } })).body.changed).toEqual([]);
  expect(audits(f.db, "inbox.chat_tier_changed").map((event) => JSON.parse(event.payload_json)))
    .toEqual([expect.objectContaining({ before: "", after: "triage" }), expect.objectContaining({ before: "triage", after: "" })]);
  expect(audits(f.db, "inbox.chat_project_bound")).toHaveLength(0);
  expect(audits(f.db, "inbox.chat_project_unbound")).toHaveLength(0);
  expect(events.filter((event) => event.type === "inbox.chat_updated").map((event) => JSON.parse(event.payload!)))
    .toEqual([{ chat_id: id, reason: "tier" }, { chat_id: id, reason: "tier" }]);
  for (const body of [{}, { tier: "loud" }]) expect((await f.call(path, { method: "PATCH", json: body })).status).toBe(400);
  expect((await f.call("/api/pi/inbox/chats/9999", { method: "PATCH", json: { tier: "triage" } })).status).toBe(404);
});
