import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 邮件积压的考题：直接跑插件的一轮，看它一次读多少、游标走到哪。 */
const me = "me@example.com", start = 1_800_000_000;
interface Mail { id: string; at: number; sent?: boolean }
let home: string, server: ReturnType<typeof Bun.serve>, mails: Mail[], fetched: number;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xw-backlog-"));
  mkdirSync(join(home, ".config/xuanwu-gmail"), { recursive: true });
  writeFileSync(join(home, ".config/xuanwu-gmail/token.json"), JSON.stringify({ email: me, access_token: "fake", refresh_token: "fake", expiry: Date.now() + 3600000 }));
  mails = []; fetched = 0;
  // 和真的一样：新的在前，一页一页给。
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const url = new URL(request.url), id = /\/messages\/(.+)$/.exec(url.pathname)?.[1];
    if (id) {
      fetched++;
      const mail = mails.find(one => one.id === id)!;
      return Response.json({ id, threadId: "t" + id, internalDate: String(mail.at * 1000), labelIds: [mail.sent ? "SENT" : "INBOX"],
        payload: { headers: [{ name: "From", value: mail.sent ? me : "chen@example.com" }, { name: "To", value: mail.sent ? "chen@example.com" : me }, { name: "Subject", value: id }], mimeType: "text/plain", body: { data: "" } } });
    }
    const q = url.searchParams.get("q")!, after = Number(/after:(\d+)/.exec(q)![1]), from = Number(url.searchParams.get("pageToken") ?? 0);
    const found = mails.filter(one => one.at > after && !!one.sent === q.includes("in:sent")).sort((a, b) => b.at - a.at);
    return Response.json({ messages: found.slice(from, from + 100).map(one => ({ id: one.id })), ...(from + 100 < found.length ? { nextPageToken: String(from + 100) } : {}) });
  } });
});
afterEach(() => { server.stop(true); rmSync(home, { recursive: true, force: true }); });

async function poll(cursor: number) {
  const child = Bun.spawn([process.execPath, "run.ts"], { cwd: join(import.meta.dir, "../../../plugins/gmail"), stdout: "pipe", stderr: "inherit",
    env: { PATH: process.env.PATH!, HOME: home, XUANWU_GMAIL_CORE: "1", XUANWU_GMAIL_ACCOUNT: me, GMAIL_API_BASE: server.url.origin, GMAIL_QUERY: "in:inbox", XUANWU_CURSOR: String(cursor) } });
  const rows = (await new Response(child.stdout).text()).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  expect(await child.exited).toBe(0);
  return { ids: rows.filter(row => row.type === "event").map(row => row.id as string), cursor: Number(rows.findLast(row => row.type === "cursor").cursor) };
}
/** 一轮接一轮，直到游标不再动。 */
async function drain(cursor: number) {
  const got = new Set<string>(), sizes: number[] = [];
  for (let i = 0; i < 12; i++) {
    const round = await poll(cursor);
    sizes.push(round.ids.length);
    for (const id of round.ids) got.add(id);
    if (round.cursor === cursor) break;
    expect(round.cursor).toBeGreaterThan(cursor);
    cursor = round.cursor;
  }
  return { got, sizes };
}

test("积压几百封时从旧到新分几轮收，每轮都有进度，一封不漏", async () => {
  mails = Array.from({ length: 450 }, (_, i) => ({ id: `m${i}`, at: start + 1000 + i * 600 }));
  const first = await poll(start);
  expect(fetched).toBeLessThanOrEqual(200);
  expect(first.ids[0]).toBe("m0");
  expect(first.cursor).toBeLessThan(mails.at(-1)!.at);
  expect((await drain(first.cursor)).got.size + first.ids.length).toBeGreaterThanOrEqual(450);
  const all = await drain(start);
  expect(all.got.size).toBe(450);
}, 30_000);

test("几百封挤在几分钟里也走得动，收件和已发送的进度不互相越过", async () => {
  mails = [...Array.from({ length: 450 }, (_, i) => ({ id: `m${i}`, at: start + 10 + Math.floor(i / 5) })),
    ...Array.from({ length: 3 }, (_, i) => ({ id: `s${i}`, at: start + 90_000 + i, sent: true }))];
  const { got, sizes } = await drain(start);
  expect(got.size).toBe(453);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(400);
}, 30_000);
