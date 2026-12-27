import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, type FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { type Lab, startLab } from "../web/server.ts";
import { sendKey } from "../web/sendKey.ts";

/** 一句话在路上断了线再发一次，只算一句；停了以后手机不再一直转。 */
let lab: Lab | undefined, dir = "";
afterEach(async () => { await lab?.stop(); lab = undefined; rmSync(dir, { recursive: true, force: true }); });
async function open(steps: FauxResponseStep[]) {
  dir = mkdtempSync(join(tmpdir(), "xuanwu-resend-"));
  lab = await startLab({ dir, port: 0, doorPort: 0, brain: (await fauxBrain(steps)).brain, home: dir });
  const post = (path: string, body: unknown) => fetch(`${lab!.url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const pair = async (name: string) => {
    const uri = new URL((await (await post("pair", { name, kind: "phone" })).json() as { uri: string }).uri);
    const base = `http://127.0.0.1:${new URL(uri.searchParams.get("hub")!).port}/api/app/messages`, authorization = `Bearer ${uri.searchParams.get("token")}`;
    return (text: string, key?: string, accept = "application/json", attachments?: string[]) => fetch(base, { method: "POST", headers: { authorization, accept, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, body: JSON.stringify({ text, attachments }) });
  };
  return { post, pair };
}
const spoken = () => lab!.core.store.all("select text from conversation where how='owner' order by id").map(row => row.text);

test("手机没等到回音，同一个编号再发一次：只记一句，还是答原来那句；别的设备用了同样的编号不受影响", async () => {
  const { pair } = await open([say("好"), say("好"), say("好")]);
  const [phone, other] = [await pair("手机"), await pair("平板")];
  const text = "跟小林说我晚到十分钟";
  const first = await (await phone(text, "m1")).json() as { turn_id: string };
  await lab!.core.idle();
  const again = await phone(text, "m1");
  expect(again.status).toBe(200);
  expect(await again.json()).toMatchObject({ ok: true, turn_id: first.turn_id });
  expect(await (await phone(text, "m1", "text/event-stream")).text()).toContain("event: completed");
  expect(spoken()).toEqual([text]);
  await other(text, "m1");
  await phone(text, "m2");
  await phone(text);
  expect(spoken()).toHaveLength(4);
  expect((await phone(text, "x".repeat(200))).status).toBe(400);
});

test("正在想的时候在网页上按全停：手机那边马上收尾，不再转十分钟", async () => {
  const { post, pair } = await open([async () => { await Bun.sleep(500); return say("晚了"); }]);
  const stream = await (await pair("手机"))("慢慢想", undefined, "text/event-stream");
  await Bun.sleep(100);
  await post("stop", { ref: "all" });
  expect(await stream.text()).toContain("event: completed");
}, 6000);

test("网页：没发成又原样再发用同一个编号；发成了、改过字或隔久了就是新的一句", () => {
  let now = 0;
  const key = sendKey(() => now);
  const first = key.of("继续");
  expect(key.of("继续")).toBe(first);
  expect(key.of("继续做")).not.toBe(first);
  const next = key.of("继续");
  expect(next).not.toBe(first);
  key.sent();
  const later = key.of("继续");
  expect(later).not.toBe(next);
  now += 11 * 60_000;
  expect(key.of("继续")).not.toBe(later);
});

test("只发附件丢了回执后原样重试，返回原消息；同号换附件或正文要拒绝", async () => {
  const { pair } = await open([say("已收到")]);
  const phone = await pair("手机");
  const file = await lab!.core.attachments.add(new File(["示例"], "资料.txt"));
  const send = (text: string, id: string) => phone(text, "file-only", "application/json", [id]);
  const first = await send("", file.id);
  expect(first.status).toBe(200);
  const { turn_id } = await first.json() as { turn_id: string };
  await lab!.core.idle();
  const retry = await send("", file.id);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ ok: true, turn_id });
  expect((await send("换了正文", file.id)).status).toBe(409);
  expect((await send("", crypto.randomUUID())).status).toBe(409);
  expect(spoken()).toEqual([""]);
});
