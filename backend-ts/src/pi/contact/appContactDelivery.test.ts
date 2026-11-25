import { expect, test } from "bun:test";
import { contactFixture, configure, outbox, ON_DUTY } from "../../http/pi/piContact.testFixture.ts";
import { createDeviceToken } from "../../http/app/deviceTokens.ts";
import { flushAppPush, startAppPush } from "../../app/appPush.ts";
import { projectAppFeed } from "../../app/feedProjection.ts";
import { FcmClient, pushMessage } from "../../app/fcm.ts";
import { sendContactMessage } from "./contactDelivery.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

useProcessTimeZone("Asia/Shanghai");
const setup = contactFixture("app-contact-");
const now = ON_DUTY;
type Fixture = Awaited<ReturnType<typeof setup>>;

function phone(f: Fixture) {
  const device = createDeviceToken(f.db, "phone");
  f.db.sqlite.run("update app_devices set push_token='fake' where id=?", [device.device.id]);
  const sent: ReturnType<typeof pushMessage>[] = [];
  class Sender extends FcmClient {
    override async send(...args: Parameters<FcmClient["send"]>) { sent.push(pushMessage(...args)); return "OK" as const; }
  }
  const sender = new Sender("unused");
  const readPage = () => projectAppFeed(f.db, now).page;
  startAppPush(f.db, { readPage, readFreshPage: readPage, readCachedPage: readPage, subscribe: () => () => {} }, undefined, sender);
  return { sender, sent };
}

const feedMessages = (f: Fixture) => projectAppFeed(f.db, now).page.items.flatMap(item => item.type === "message" ? [item] : []);
const notice = (key = "k1", text = "部署好了，可以在手机上试试") =>
  ({ kind: "pi_user_notice" as const, text, idempotencyKey: key, now, conversationID: "conv-a" });

test("App-only: notify lands in the feed as a 玄武 message and pushes once without the body", async () => {
  const f = await setup();
  const { sender, sent } = phone(f);
  const result = sendContactMessage(f.db, notice());
  expect(result.status).toBe("app_delivered");
  expect(result.intent).toMatchObject({ kind: "app_contact", target_channel: "app", state: "sent" });
  const messages = feedMessages(f);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ role: "xuanwu", text: "部署好了，可以在手机上试试" });
  await flushAppPush(f.db, sender, now);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.message.notification).toEqual({ title: "玄武有话跟你说" });
  expect(JSON.stringify(sent)).not.toContain("部署好了");
  await flushAppPush(f.db, sender, new Date(now.getTime() + 120_000));
  expect(sent).toHaveLength(1);
});

test("same idempotency key writes once", async () => {
  const f = await setup(); phone(f);
  expect(sendContactMessage(f.db, notice()).status).toBe("app_delivered");
  expect(sendContactMessage(f.db, notice()).status).toBe("duplicate");
  expect(feedMessages(f)).toHaveLength(1);
});

test("no IM route and no App device stays not_configured and writes nothing", async () => {
  const f = await setup();
  expect(sendContactMessage(f.db, notice()).status).toBe("not_configured");
  expect(feedMessages(f)).toHaveLength(0);
});

test("with a push-capable App, contact goes to the App even when an IM channel is configured", async () => {
  const f = await setup(); configure(f); phone(f);
  const result = sendContactMessage(f.db, notice());
  expect(result.status).toBe("app_delivered");
  expect(outbox(f)).toHaveLength(0);
  expect(feedMessages(f)).toHaveLength(1);
});

test("configured IM channel without an App device still sends to IM", async () => {
  const f = await setup(); configure(f);
  const result = sendContactMessage(f.db, notice());
  expect(result.status).not.toBe("app_delivered");
  expect(outbox(f)).toHaveLength(1);
  expect(feedMessages(f)).toHaveLength(0);
});

test("pending digest and brief never go to the App through contact", async () => {
  const f = await setup(); phone(f);
  expect(sendContactMessage(f.db, { ...notice("d"), kind: "pending_digest" }).status).toBe("not_configured");
  expect(sendContactMessage(f.db, { ...notice("b"), kind: "brief" }).status).toBe("not_configured");
  expect(feedMessages(f)).toHaveLength(0);
});

test("text is redacted before it reaches the feed", async () => {
  const f = await setup(); phone(f);
  sendContactMessage(f.db, notice("s", "token: sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"));
  expect(feedMessages(f)[0]!.text).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
});


test("completion contact push opens its draft card without exposing the notice body", async () => {
  const f = await setup();
  const { sender, sent } = phone(f);
  sendContactMessage(f.db, { ...notice("completion"), payload: { card_id: "proposal:inbox-completion-reply:issue:101" } });
  await flushAppPush(f.db, sender, now);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.message.data.card_id).toBe("proposal:inbox-completion-reply:issue:101");
  expect(sent[0]!.message.notification).toEqual({ title: "玄武有话跟你说" });
});
