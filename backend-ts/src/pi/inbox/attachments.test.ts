import { expect, test } from "bun:test";
import { mkdtemp, writeFile } from "node:fs/promises";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/database.ts";
import { createIssue } from "../../db/repositories/issueCreate.ts";
import { createProject } from "../../db/repositories/projects.ts";
import { runAttachment, safeName } from "../../cli/attachment.ts";
import { registerInboxAttachmentRoutes } from "../../http/pi/inboxAttachmentsApi.ts";
import { createRouter } from "../../http/router.ts";
import { insideDir } from "../../integrations/sourcePlugins/pluginMedia.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { prefetchIssueAttachments } from "./attachmentPrefetch.ts";
import {
  eventAttachmentViews, fetchEventAttachment, issueAttachmentSection, parseIssueAttachments, type AttachmentFetch,
} from "./attachments.ts";
import { ingestInboxEvent } from "./inboxIngest.ts";
import { validateSourceEventLine } from "./sourceEvent.ts";

// 消息附件：只记元数据，用到时由中心取（personal-agent-experience 10.4）。全部为构造数据和假插件。
const trackDatabase = useDatabaseCleanup();

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-attachments-"));
  const db = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  const line = validateSourceEventLine({
    type: "event", id: "m-1", occurred_at: "2026-11-05T06:02:00.000Z", chat: { key: "c-1", type: "direct", label: "琳" }, thread_key: "",
    sender: { key: "u-lin", name: "琳" }, is_self: false, text: "[图片消息] [文件] 排期.xlsx", reply_target: null, hints: {}, url: null,
    attachments: [
      { kind: "image", name: "", ref: JSON.stringify({ message_id: "m-1", index: 0 }) },
      { kind: "file", name: "排期.xlsx", ref: JSON.stringify({ message_id: "m-1", index: 1 }) },
      { kind: "weird", name: "x", ref: "" },
    ]
  });
  if (!line.ok) throw new Error(line.reason);
  const result = ingestInboxEvent(db, line.event, { source: "dingtalk", selfIds: ["me"], now: new Date("2030-01-01T00:00:00.000Z") });
  if (result.status !== "stored") throw new Error(result.status);
  const calls: string[] = [];
  const fetch: AttachmentFetch = async (source, ref, outDir) => {
    calls.push(`${source}|${ref}`);
    // 插件一次把这条消息的两个附件都下下来
    await writeFile(join(outDir, "a.png"), "PNG");
    await writeFile(join(outDir, "排期.xlsx"), "XLSX");
    return { ok: true, files: ["a.png", "排期.xlsx"] };
  };
  return { root, db, eventId: result.eventId, fetch, calls, stateDir: join(root, "state") };
}

test("event lines keep only well-formed attachment metadata; the page sees names and refs", async () => {
  const f = await setup();
  const views = eventAttachmentViews(f.db, [f.eventId]).get(f.eventId)!;
  expect(views.map((view) => [view.kind, view.name, view.ref, view.cached])).toEqual([
    ["image", "图片 1", `${f.eventId}:0`, false], ["file", "排期.xlsx", `${f.eventId}:1`, false],
  ]);
});

test("the first fetch goes through the plugin and is cached; the next one reads the cache", async () => {
  const f = await setup();
  const file = await fetchEventAttachment(f.db, { stateDir: f.stateDir, fetch: f.fetch }, f.eventId, 1);
  expect(readFileSync(file.path, "utf8")).toBe("XLSX");
  expect(file.name).toBe("排期.xlsx");
  expect(file.mime).toContain("spreadsheet");
  await fetchEventAttachment(f.db, { stateDir: f.stateDir, fetch: f.fetch }, f.eventId, 1);
  expect(f.calls).toHaveLength(1);
  expect(eventAttachmentViews(f.db, [f.eventId]).get(f.eventId)![1]!.cached).toBe(true);
  await expect(fetchEventAttachment(f.db, { stateDir: f.stateDir, fetch: f.fetch }, f.eventId, 9)).rejects.toThrow("没有这个附件");
  const failing: AttachmentFetch = async () => ({ ok: false, error: "dws 未登录" });
  await expect(fetchEventAttachment(f.db, { stateDir: f.stateDir, fetch: failing }, f.eventId, 0)).rejects.toThrow("dws 未登录");
});

test("the route serves the file inline or as a download, sandboxed", async () => {
  const f = await setup();
  const router = createRouter();
  registerInboxAttachmentRoutes(router, { database: f.db, stateDir: f.stateDir, fetch: f.fetch });
  const response = await router.handle(new Request(`http://x/api/pi/inbox/attachments/${f.eventId}:0`));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("content-security-policy")).toContain("sandbox");
  expect(await response.text()).toBe("PNG");
  const download = await router.handle(new Request(`http://x/api/pi/inbox/attachments/${f.eventId}:1?download=1`));
  expect(download.headers.get("content-disposition")).toStartWith("attachment;");
  expect((await router.handle(new Request("http://x/api/pi/inbox/attachments/nope"))).status).toBe(400);
});

test("issues created from the chat list the attachments; checked ones are prefetched once the issue starts", async () => {
  const f = await setup();
  const section = issueAttachmentSection(f.db, [`external_event:${f.eventId}`, "external_event:99999"]);
  expect(section).toContain("## 附件");
  expect(section).toContain(`xuanwu attachment get ${f.eventId}:0`);
  expect(parseIssueAttachments(`做点事\n\n${section}`)).toEqual([{ checked: true, ref: `${f.eventId}:0` }, { checked: true, ref: `${f.eventId}:1` }]);
  expect(issueAttachmentSection(f.db, ["external_event:99999"])).toBe("");
  createProject(f.db, { id: "p", name: "p", cwd: f.root });
  const issueId = createIssue(f.db, { project_id: "p", title: "t", description: `x\n\n${section}`, status: "triage" } as never).id;
  expect(await prefetchIssueAttachments(f.db, { stateDir: f.stateDir, fetch: f.fetch }, issueId)).toBe(-1);
  f.db.sqlite.run("update issues set status='todo' where id=?", [issueId]);
  expect(await prefetchIssueAttachments(f.db, { stateDir: f.stateDir, fetch: f.fetch }, issueId)).toBe(2);
});

test("plugin file paths must stay inside the output dir", async () => {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-media-"));
  mkdirSync(join(root, "out"));
  await writeFile(join(root, "out", "ok.png"), "x");
  await writeFile(join(root, "secret.txt"), "x");
  expect(insideDir(join(root, "out"), "ok.png")).toBe("ok.png");
  expect(insideDir(join(root, "out"), "../secret.txt")).toBeNull();
  expect(insideDir(join(root, "out"), "missing.png")).toBeNull();
});

test("xuanwu attachment get saves the file into .xuanwu/attachments", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "xuanwu-cli-attachment-"));
  const fetcher = (async (url: string | URL | Request) => {
    expect(String(url)).toContain("/api/pi/inbox/attachments/12%3A0?download=1");
    return new Response("PNG", { headers: { "content-disposition": "attachment; filename*=UTF-8''%E6%88%AA%E5%9B%BE.png" } });
  }) as typeof fetch;
  const output = await runAttachment(["get", "12:0", "--addr", "127.0.0.1:1"], () => undefined, fetcher, cwd);
  expect(output.trim()).toBe(join(cwd, ".xuanwu/attachments/12-0-截图.png"));
  expect(readFileSync(output.trim(), "utf8")).toBe("PNG");
  expect(safeName("../../etc/passwd")).toBe("passwd");
  await expect(runAttachment(["get", "bad"], () => undefined, fetcher, cwd)).rejects.toThrow("usage");
});
