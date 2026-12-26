/**
 * Gmail 插件进程测试：run.ts / send.ts 对着本机假 Gmail API（构造数据）跑，令牌放在临时目录。
 * 不访问 Google。GMAIL_API_BASE / GMAIL_STATE_DIR 只在测试里用来指向假服务与临时目录。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSend, type ActionCommand } from "../../src/integrations/sourcePlugins/pluginActions.ts";
import { LocalPluginHost } from "../../src/integrations/sourcePlugins/localPluginHost.ts";
import { validateSourceEventLine } from "../../src/pi/inbox/sourceEvent.ts";

const ME = "me@example.com";
const T0 = 1793433600000;
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

const MESSAGES: Record<string, unknown> = {
  m1: { id: "m1", threadId: "t-100", internalDate: String(T0), labelIds: ["INBOX"], payload: { mimeType: "text/plain", headers: [{ name: "From", value: "王经理 <wang@partner.example>" }, { name: "Subject", value: "报价单" }, { name: "Message-ID", value: "<m1@p>" }], body: { data: b64("请确认") } } },
  m2: { id: "m2", threadId: "t-100", internalDate: String(T0 + 60_000), labelIds: ["SENT"], payload: { mimeType: "text/plain", headers: [{ name: "From", value: ME }, { name: "To", value: "wang@partner.example" }, { name: "Subject", value: "Re: 报价单" }], body: { data: b64("周五前") } } }
};

let stateDir = "";
let server: ReturnType<typeof Bun.serve>;
let queries: string[] = [];
let sends: { raw: string; threadId: string }[] = [];
let sendMode: "ok" | "reject" | "lost" = "ok";

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "xuanwu-gmail-state-"));
  writeFileSync(join(stateDir, "token.json"), JSON.stringify({ access_token: "fake", refresh_token: "fake-refresh", expiry: Date.now() + 3_600_000, email: ME }));
  queries = [];
  sends = [];
  sendMode = "ok";
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/users/me/messages") {
        const q = url.searchParams.get("q") ?? "";
        queries.push(q);
        return Response.json({ messages: q.startsWith("in:sent") ? [{ id: "m2" }] : [{ id: "m1" }] });
      }
      const match = /^\/users\/me\/messages\/([^/]+)$/.exec(url.pathname);
      if (match && match[1] !== "send") return Response.json(MESSAGES[match[1]!]);
      if (url.pathname === "/users/me/messages/send") {
        if (sendMode === "reject") return new Response("forbidden", { status: 403 });
        sends.push((await request.json()) as { raw: string; threadId: string });
        if (sendMode === "lost") return new Response("断了");
        return Response.json({ id: `sent-${sends.length}`, threadId: "t-100" });
      }
      return new Response("not found", { status: 404 });
    }
  });
});

afterEach(() => {
  server.stop(true);
  rmSync(stateDir, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: stateDir, GMAIL_STATE_DIR: stateDir, GMAIL_API_BASE: `http://127.0.0.1:${server.port}`, ...extra };
}

describe("gmail run.ts", () => {
  test("emits inbox and sent mail of one thread oldest-first, then a cursor", async () => {
    const proc = Bun.spawn(["bun", "run.ts"], { cwd: import.meta.dir, env: env({ XUANWU_CURSOR: String(T0 / 1000 - 600), GMAIL_SELF_ADDRESSES: "[]" }), stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    const lines = stdout.trim().split("\n").map((text) => JSON.parse(text));
    expect(lines.slice(0, 2).map((item) => [item.id, item.chat.key, item.is_self])).toEqual([["m1", "t-100", false], ["m2", "t-100", true]]);
    for (const item of lines.slice(0, 2)) expect(validateSourceEventLine(item).ok).toBe(true);
    expect(lines[2]).toEqual({ type: "cursor", cursor: String((T0 + 60_000) / 1000) });
    expect(queries).toEqual([`(in:inbox -category:promotions -category:social) after:${T0 / 1000 - 900}`, `in:sent after:${T0 / 1000 - 900}`]);
  }, 20_000);

  test("without a login it fails without emitting a cursor", async () => {
    rmSync(join(stateDir, "token.json"));
    const proc = Bun.spawn(["bun", "run.ts"], { cwd: import.meta.dir, env: env(), stdout: "pipe", stderr: "pipe" });
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
  }, 20_000);
});

describe("gmail send.ts", () => {
  const spec = (): ActionCommand => ({ cwd: import.meta.dir, command: { executable: "bun", args: ["send.ts"] }, env: env(), timeoutMs: 15_000 });
  const target = { threadId: "t-100", messageId: "<m1@p>", subject: "报价单", to: "wang@partner.example" };

  test("sends once per idempotency key into the thread; a retry returns the same message id", async () => {
    const host = new LocalPluginHost();
    expect(await runSend(host, spec(), { idempotency_key: "act-1", reply_target: target, text: "收到" })).toEqual({ kind: "sent", providerMessageRef: "sent-1" });
    expect(await runSend(host, spec(), { idempotency_key: "act-1", reply_target: target, text: "收到" })).toEqual({ kind: "sent", providerMessageRef: "sent-1" });
    expect(sends).toHaveLength(1);
    expect(sends[0]!.threadId).toBe("t-100");
    const raw = Buffer.from(sends[0]!.raw, "base64url").toString("utf8");
    expect(raw).toContain("To: wang@partner.example");
    expect(raw).toContain("In-Reply-To: <m1@p>");
  }, 30_000);

  test("服务端已经收到，回执断了，新进程拿同一个键重试也不能重发", async () => {
    const request = { idempotency_key: "lost", reply_target: target, text: "收到" };
    sendMode = "lost";
    expect((await runSend(new LocalPluginHost(), spec(), request)).kind).toBe("unknown");
    sendMode = "ok";
    expect((await runSend(new LocalPluginHost(), spec(), request)).kind).toBe("unknown");
    expect(sends).toHaveLength(1);
  });

  test("server rejection is failed; a dropped connection is unknown; bad targets never reach the API", async () => {
    const host = new LocalPluginHost();
    sendMode = "reject";
    expect((await runSend(host, spec(), { idempotency_key: "k1", reply_target: target, text: "hi" })).kind).toBe("failed");
    // Server gone: the request may or may not have gone out.
    server.stop(true);
    expect((await runSend(host, spec(), { idempotency_key: "k2", reply_target: target, text: "hi" })).kind).toBe("unknown");
    expect((await runSend(host, spec(), { idempotency_key: "k3", reply_target: { threadId: "t-1" }, text: "hi" })).kind).toBe("failed");
    expect(sends).toHaveLength(0);
  }, 30_000);
});

test("用假 OAuth 登录，换号没拿到刷新令牌时不能沿用原账号的", async () => {
  writeFileSync(join(stateDir, "client.json"), JSON.stringify({ installed: { client_id: "demo", client_secret: "fake-secret" } }));
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
    return new URL(req.url).pathname === "/token" ? Response.json({ access_token: "new-account-access" })
      : Response.json({ emailAddress: "new@example.com" });
  } });
  const base = mock.url.origin;
  const proc = Bun.spawn([process.execPath, "auth.ts", "login"], { cwd: import.meta.dir,
    env: env({ GMAIL_TOKEN_URL: base + "/token", GMAIL_API_BASE: base, GMAIL_AUTH_URL: base + "/consent" }), stdout: "pipe", stderr: "pipe" });
  try {
    let output = "";
    for await (const chunk of proc.stdout) {
      output += Buffer.from(chunk).toString();
      const link = output.split("\n").find(s => s.startsWith(base + "/consent?") && s.includes("&state="));
      if (!link || !output.includes("自动完成")) continue;
      const params = new URL(link).searchParams;
      expect(params.get("scope")).toContain("gmail.send");
      expect(params.get("scope")).toContain("gmail.readonly");
      expect(params.get("code_challenge_method")).toBe("S256");
      const back = new URL(params.get("redirect_uri")!);
      expect(back.hostname).toBe("127.0.0.1");
      back.searchParams.set("state", params.get("state")!);
      back.searchParams.set("code", "fake");
      await fetch(back);
    }
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("refresh token");
    expect(output).not.toMatch(/fake-secret|new-account-access|fake-refresh/);
    expect((await Bun.file(join(stateDir, "token.json")).json()).email).toBe(ME);
  } finally { mock.stop(true); proc.kill(); }
});

test("刷新途中换号，旧请求既不能覆盖新凭据，也不能拿旧账号继续操作", async () => {
  const { accessToken, storedToken, writeSecret } = await import("./gmail.ts");
  const file = join(stateDir, "token.json");
  writeSecret(file, { ...storedToken(env()), expiry: 0 });
  writeSecret(join(stateDir, "client.json"), { installed: { client_id: "demo", client_secret: "fake" } });
  const switched = { email: "new@example.com", access_token: "fresh", refresh_token: "new-refresh", expiry: Date.now() + 3600000 };
  const mock = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() {
    writeSecret(file, switched);
    return Response.json({ access_token: "late" });
  } });
  try {
    await expect(accessToken(env({ GMAIL_TOKEN_URL: mock.url.origin }))).rejects.toThrow("登录已变");
    expect(storedToken(env())).toEqual(switched);
  } finally { mock.stop(true); }
});

test("查登录和拉信之间换号，不用原账号的游标发请求", async () => {
  const proc = Bun.spawn([process.execPath, "run.ts"], { cwd: import.meta.dir, env: env({
    XUANWU_GMAIL_CORE: "1", XUANWU_GMAIL_ACCOUNT: "other@example.com", XUANWU_CURSOR: "1793433600"
  }), stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).not.toBe(0);
  expect(await new Response(proc.stdout).text()).toBe("");
  expect(queries).toHaveLength(0);
});
