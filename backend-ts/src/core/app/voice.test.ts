import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openKeys } from "../apiKeys.ts";
import { snapshot } from "../backup/snapshot.ts";
import { secrets } from "../backup/privacy.ts";
import { fauxBrain } from "../exam/faux.ts";
import { closeWeb, dirs, keepLab } from "../exam/web.ts";
import { startLab } from "../web/server.ts";

const secret = "voice-" + crypto.randomUUID();
const recording = "recording-" + crypto.randomUUID();
const mp3 = new Uint8Array([73, 68, 51, 3, 0, 0, 0, 0, 0, 0]);
let service: Bun.Server<undefined>;
afterEach(() => { closeWeb(); void service?.stop(true); });

async function open() {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-voice-"));
  dirs.push(dir);
  const calls: { path: string; key: string | null; body: unknown }[] = [];
  const fake = { fail: false, slow: false, echo: false, plain: false, echoHeader: false };
  service = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const path = new URL(req.url).pathname, key = req.headers.get("authorization");
    const asr = path.endsWith("transcriptions");
    const body = asr ? await req.formData() : await req.json();
    calls.push({ path, key, body });
    if (fake.slow) await Bun.sleep(500);
    if (fake.fail || key?.endsWith("-bad")) return new Response("denied " + key, { status: 401 });
    if (asr) return fake.plain ? new Response(" 好 ") : Response.json({ text: fake.echo ? key : " 你好 " });
    return new Response(fake.echo ? key : mp3, { headers: { "content-type": fake.echoHeader ? "audio/mpeg; token=" + key : "audio/mpeg" } });
  } });
  const baseUrl = service.url.href + "v1/";
  const asr = { act: "save", kind: "asr", baseUrl, model: "listen", apiKey: secret };
  const tts = { act: "save", kind: "tts", baseUrl: baseUrl + "audio/speech", model: "read", apiKey: secret + "-two", voice: "nova" };
  const start = () => startLab({ dir, home: dir, port: 0, real: false,
    models: { main: "main", helper: "helper", make: async () => (await fauxBrain([])).brain, voiceTimeoutMs: 150 } }).then(keepLab);
  let lab = await start();
  const post = (body: unknown, path = "voice") => fetch(lab.url + "/api/" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const uri = new URL((await (await post({ name: "手机" }, "pair")).json() as { uri: string }).uri);
  const phone = (path: string, body?: unknown, token = uri.searchParams.get("token")) =>
    fetch("http://127.0.0.1:" + new URL(lab.doorUrl()!).port + "/api/app/voice/" + path, {
      method: body === undefined ? "GET" : "POST", headers: { authorization: "Bearer " + token },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  const get = async (path: string) => (await fetch(lab.url + "/api/" + path)).text();
  return { dir, calls, fake, asr, tts, phone, post, get, async restart() { await lab.stop(); lab = await start(); } };
}

function audio(data: BlobPart = recording) {
  const form = new FormData();
  form.append("file", new File([data], "voice.m4a", { type: "audio/mp4" }));
  form.append("language", " zh ");
  return form;
}

test("App 只在 status 为 404 时收起入口。试通后立刻出现，识别和朗读可以单独关掉", async () => {
  const { post, phone, asr, tts, calls } = await open();
  expect((await phone("status", undefined, "wrong")).status).toBe(401);
  expect((await phone("status")).status).toBe(404);
  expect((await phone("transcribe", new FormData())).status).toBe(503);
  expect((await phone("speak", { text: "你好" })).status).toBe(503);
  expect((await post(asr)).status).toBe(200);
  expect(calls).toHaveLength(1);
  expect((calls[0].body as FormData).get("file")).toBeInstanceOf(File);
  expect(await (await phone("status")).json()).toEqual({ asr_enabled: true, tts_enabled: false, asr_model: "listen", tts_model: "", tts_voice: "", auto_speak: true });
  expect((await post(tts)).status).toBe(200);
  expect(calls).toHaveLength(2);
  expect(await (await phone("status")).json()).toEqual({ asr_enabled: true, tts_enabled: true, asr_model: "listen", tts_model: "read", tts_voice: "nova", auto_speak: true });
  for (const kind of ["asr", "tts"]) expect((await post({ kind, act: "remove" })).status).toBe(200);
  expect((await phone("status")).status).toBe(404);
});

test("重开后按原合同转发，录音不进附件和流水，备份与网页拿不到密钥", async () => {
  const { post, phone, asr, tts, calls, fake, dir, restart, get } = await open();
  for (const body of [asr, tts]) expect((await post(body)).status).toBe(200);
  await restart();
  expect(await (await phone("transcribe", audio())).json()).toEqual({ text: "你好" });
  const { path, key, body } = calls.at(-1)!;
  expect([path, key]).toEqual(["/v1/audio/transcriptions", "Bearer " + secret]);
  const form = body as FormData, file = form.get("file") as File;
  expect([form.get("model"), form.get("language"), file.name, await file.text()]).toEqual(["listen", "zh", "voice.m4a", recording]);
  fake.plain = true;
  expect(await (await phone("transcribe", audio())).json()).toEqual({ text: "好" });
  const response = await phone("speak", { text: "字".repeat(4001), speed: 3, voice: "other" });
  expect(response.headers.get("content-type")).toBe("audio/mpeg");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp3);
  expect(calls.at(-1)).toEqual({ path: "/v1/audio/speech", key: "Bearer " + tts.apiKey,
    body: { model: "read", input: "字".repeat(4000), voice: "other", speed: 2, response_format: "mp3" } });
  await phone("speak", { text: "你好" });
  expect(calls.at(-1)?.body).toMatchObject({ voice: "nova", speed: 1 });
  const keyFile = join(dir, "chatgpt/api-keys.json");
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  expect(readFileSync(keyFile, "utf8")).toContain(secret);
  const copy = snapshot({ dir, home: dir }, Date.now());
  expect(readdirSync(copy)).not.toContain("chatgpt");
  expect(secrets(dir).mask(secret)).not.toContain(secret);
  expect(openKeys(dir).choices()).toEqual([]);
  for (const text of [await get("state"), await get("trace"), await (await phone("status")).text()]) expect(text).not.toContain(secret);
  for (const name of readdirSync(dir, { recursive: true })) {
    const path = join(dir, String(name));
    if (!statSync(path).isFile()) continue;
    const bytes = readFileSync(path);
    if (path !== keyFile) expect(bytes.includes(secret)).toBe(false);
    expect(bytes.includes(recording)).toBe(false);
  }
});

test("空文件、超过 25 MB、空文字都不发给语音服务", async () => {
  const { post, phone, asr, tts, calls } = await open();
  for (const body of [asr, tts]) expect((await post(body)).status).toBe(200);
  for (const form of [new FormData(), audio(""), audio(new Uint8Array(25 * 1024 * 1024 + 1))]) {
    expect((await phone("transcribe", form)).status).toBe(400);
  }
  expect((await phone("speak", { text: " " })).status).toBe(400);
  expect(calls).toHaveLength(2);
});

test("密钥错了或超时不覆盖旧值，不能把旧密钥转发到别处，上游回显也不泄露", async () => {
  const { post, phone, asr, tts, fake, calls } = await open();
  const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    for (const body of [asr, tts]) {
      expect((await post(body)).status).toBe(200);
      const bad = await post({ ...body, apiKey: secret + "-bad" });
      expect(bad.status).toBe(409);
      expect(await bad.text()).not.toContain(secret);
      const count = calls.length;
      expect((await post({ ...body, baseUrl: asr.baseUrl + "other", apiKey: undefined })).status).toBe(409);
      expect(calls).toHaveLength(count);
    }
    for (const mode of ["slow", "fail", "echo"] as const) {
      fake[mode] = true;
      expect((await post({ ...asr, model: "bad" })).status).toBe(409);
      for (const response of [await phone("transcribe", audio()), await phone("speak", { text: "你好" })]) {
        expect(response.status).toBe(502);
        expect(await response.text()).not.toContain(secret);
      }
      fake[mode] = false;
    }
    fake.echoHeader = true;
    const speech = await phone("speak", { text: "你好" });
    expect(speech.headers.get("content-type")).not.toContain(secret);
    expect((await phone("transcribe", audio())).status).toBe(200);
    expect(calls.at(-1)?.key).toBe("Bearer " + secret);
    expect((calls.at(-1)?.body as FormData).get("model")).toBe("listen");
    expect(Bun.inspect(logs.map(log => log.mock.calls))).not.toContain(secret);
  } finally { for (const log of logs) log.mockRestore(); }
});
