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

test("续聊把附件副本交给原电脑，设置和文件都参与去重，不能指定本地路径", async () => {
  dir = mkdtempSync(join(tmpdir(), "xw-web-files-"));
  const { brain } = await fauxBrain();
  brain.online = false;
  const heard = { agent: "codex", id: "one", cwd: "/project", project: "项目", branch: "main", host: "far",
    title: "任务", said: "好了", promptAt: 10, stopAt: 20, ended: false };
  const sent: unknown[] = [], copied: string[] = [];
  let live = true;
  const site: Site = { id: "node_far", name: "远程",
    async transfer(path) {
      copied.push(await Bun.file(path).text());
      return "/remote/work/说明.txt";
    },
    async ask(ask) {
      if (ask.do === "list") return [heard];
      if (ask.do === "read") return [];
      if (ask.do === "inspect") return live ? { can_reply: true, delivery: "live" } : { can_reply: true, models: [] };
      if (ask.do === "send") {
        sent.push(ask.input);
        return { message_id: ask.input.message_id, status: "completed" };
      }
      return null;
    } };
  const web = lab = await startLab({ dir, home: dir, port: 0, brain, sites: () => [site] });
  const page = async (id: string) => await (await fetch(web.url + "/api/page?id=remote&item=" + encodeURIComponent(id))).json();
  const { subject_key } = (await page("")).sessions[0];
  const { version } = await page(subject_key);
  const form = new FormData();
  form.append("file", new File(["确实拿到内容"], "说明.txt"));
  const { id } = await (await fetch(web.url + "/api/upload", { method: "POST", headers: { origin: web.url }, body: form })).json();
  const settings = { model: "fixture", effort: "high", speed: "fast" };
  const post = async (change: object) => (await fetch(web.url + "/api/subject", {
    method: "POST", headers: { "content-type": "application/json", origin: web.url },
    body: JSON.stringify({ op: "replySession", subjectKey: subject_key, version, text: "看附件", requestId: "with-file", settings, files: [id], ...change }),
  })).status;
  expect(await post({ files: ["/some/file"] })).toBe(400);
  expect(await post({ files: [crypto.randomUUID()] })).toBe(409);
  expect(await post({ settings: { ...settings, sandbox: "unsafe" } })).toBe(400);
  expect(await post({})).toBe(409);
  expect(copied).toEqual([]);
  live = false;
  expect(await post({})).toBe(200);
  expect(await post({})).toBe(200);
  expect(await post({ settings: { ...settings, speed: "standard" } })).toBe(409);
  expect(await post({ files: undefined })).toBe(409);
  for (let i = 0; i < 60 && !sent.length; i++) { web.core.tick(); await Bun.sleep(30); }
  expect(copied).toEqual(["确实拿到内容"]);
  expect(sent).toMatchObject([{ settings, text: expect.stringContaining("/remote/work/说明.txt") }]);
  expect(sent).toHaveLength(1);
});
