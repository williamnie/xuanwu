import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxBrain } from "../exam/faux.ts";
import type { Site } from "../packages/remote/remote.ts";
import { type Lab, startLab } from "./server.ts";

let dir = "", lab: Lab | undefined;
afterEach(async () => { await lab?.stop(); lab = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

test("网页回本人会话按设备定位，丢回执后原话只送给原机一次", async () => {
  dir = mkdtempSync(join(tmpdir(), "xw-web-reply-"));
  const { brain } = await fauxBrain();
  brain.online = false;
  const sent: Array<{ machine: string; cwd: string; text: string }> = [];
  let observed = 0, messageId = "";
  const sites: Site[] = ["near", "far"].map(name => {
    const heard = { agent: "codex", id: "same", cwd: join(dir, name), project: "同名项目", branch: "main", host: name,
      title: "同名会话", said: "你选哪个？", promptAt: Date.now() - 60_000, stopAt: Date.now(), ended: false };
    return { id: name, name, async ask(input) {
      if (input.do === "list") return [heard];
      if (input.do === "read") return [{ at: heard.stopAt, assistant: heard.said }];
      if (input.do === "inspect") return { can_reply: true };
      if (input.do === "send") {
        sent.push({ machine: name, cwd: input.input.cwd, text: input.input.text });
        messageId = input.input.message_id;
        throw new Error("fixture dropped acknowledgement");
      }
      if (input.do === "status") {
        observed++;
        return { status: "completed", message_id: messageId };
      }
      return null;
    } };
  });
  const web = lab = await startLab({ dir, home: dir, port: 0, brain, sites: () => sites });
  const get = (path: string) => fetch(web.url + path);
  const post = (value: unknown, withOrigin = true) => fetch(web.url + "/api/subject", {
    method: "POST", headers: { "content-type": "application/json", ...(withOrigin ? { origin: web.url } : {}) }, body: JSON.stringify(value),
  });
  const list = await (await get("/api/page?id=remote&item=")).json() as { sessions: Array<{ machine: string; id: string; subject_key: string }> };
  expect(new Set(list.sessions.map(one => one.subject_key)).size).toBe(2);
  expect((await get("/api/page?id=remote&item=codex%3Asame")).status).toBe(404);
  const key = list.sessions.find(one => one.machine === "far")!.subject_key;
  const detail = await (await get(`/api/page?id=remote&item=${encodeURIComponent(key)}`)).json() as { version: string };
  const text = "  用第二个方案\n保留原样  ";
  const request = { op: "replySession", subjectKey: key, version: detail.version, requestId: "web-reply-fixture", text };
  expect((await post(request, false)).status).toBe(415);
  expect((await post({ ...request, cwd: join(dir, "near") })).status).toBe(400);
  expect((await post({ ...request, text: "/approve" })).status).toBe(409);
  const results = await Promise.all([post(request), post(request)]);
  expect(results.every(one => one.status === 200 || one.status === 202)).toBe(true);
  expect(results.some(one => one.status === 200)).toBe(true);
  const end = Date.now() + 5500;
  while (!observed && Date.now() < end) { web.core.tick(); await Bun.sleep(50); }
  expect(observed).toBeGreaterThan(0);
  expect(sent).toEqual([{ machine: "far", cwd: join(dir, "far"), text }]);
  expect((await post(request)).status).toBe(200);
  expect((await post({ ...request, text: "另一句话" })).status).toBe(409);
  expect(sent).toHaveLength(1);
}, 10_000);
