import { expect, test } from "bun:test";
import type { AppCard, AppFeedPage } from "../../app/appContract.ts";
import { autonomyFixture, BASE_URL } from "../pi/piInboxAutonomy.testFixture.ts";
import { createRequestHandler } from "../server.ts";
import { createDeviceToken } from "./deviceTokens.ts";

const setup = autonomyFixture("xuanwu-app-card-read-");

test("M3.3：手机令牌能单独读一张卡，卡不存在返回 404", async () => {
  const f = await setup();
  f.inboxProposal({ type: "message.reply_draft" });
  const phone = createDeviceToken(f.db, "phone");
  const handle = createRequestHandler(f.router, "master", { database: f.db });
  const get = (path: string, token = phone.token) => handle(new Request(BASE_URL + path, { headers: { authorization: `Bearer ${token}` } }));
  const page = await (await get("/api/app/feed")).json() as AppFeedPage;
  const card = page.items.flatMap(item => item.type === "card" ? [item.card] : [])[0]!;
  expect(card).toBeDefined();
  const response = await get(`/api/app/cards/${encodeURIComponent(card.id)}`);
  expect(response.status).toBe(200);
  expect(await response.json() as AppCard).toEqual(card);
  expect((await get("/api/app/cards/nope")).status).toBe(404);
  expect((await get(`/api/app/cards/${encodeURIComponent(card.id)}`, "bad")).status).toBe(401);
});
