// TD-8 L3：从本机 Pi 导入凭据。数据全部是构造的，源目录是临时目录（不读真实 ~/.pi）。
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { PEER_ADDRESS_HEADER, recordRequestPeerAddress } from "../peerAddress.ts";
import { createDefaultRouter } from "../server.ts";

const tempRoots: string[] = [];
afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-pi-import-"));
  tempRoots.push(root);
  const database = await openDatabase({ stateDir: join(root, "state") });
  const piDir = join(root, "fake-home", ".pi", "agent");
  const router = createDefaultRouter({ database, localPiAgentDir: piDir });
  return { database, piDir, router };
}

function authPath(database: RunnerDatabase): string {
  return join(dirname(database.path), "pi-runtime", "agent", "auth.json");
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function importRequest(peer: string | null, forwarded?: string): Request {
  const request = new Request("http://127.0.0.1:3008/api/pi/credentials/import-local-pi", {
    method: "POST",
    ...(forwarded ? { headers: { [PEER_ADDRESS_HEADER]: forwarded } } : {})
  });
  if (peer !== null) recordRequestPeerAddress(request, { requestIP: () => ({ address: peer }) });
  return request;
}

describe("POST /api/pi/credentials/import-local-pi", () => {
  test("本机访问：逐个复制，玄武已有的 provider 不覆盖，源文件只读不改", async () => {
    const { database, piDir, router } = await fixture();
    const source = {
      anthropic: { type: "oauth", access: "synthetic-pi-anthropic", refresh: "synthetic-pi-renew", expires: 1 },
      openai: { type: "api_key", key: "synthetic-pi-openai-key" },
      "github-copilot": { type: "oauth", access: "synthetic-pi-copilot", refresh: "synthetic-pi-copilot-renew", expires: 2 },
      broken: { access: "synthetic-no-type" },
      "not-object": "synthetic-string"
    };
    await writeJson(join(piDir, "auth.json"), source);
    const sourceBefore = await readFile(join(piDir, "auth.json"), "utf8");
    await writeJson(authPath(database), { openai: { type: "api_key", key: "synthetic-xuanwu-own-key" } });

    const response = await router.handle(importRequest("127.0.0.1"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ imported: ["anthropic", "github-copilot"], skipped: ["openai"], invalid: ["broken", "not-object"] });
    expect(JSON.stringify(body)).not.toContain("synthetic-pi");

    const stored = JSON.parse(await readFile(authPath(database), "utf8"));
    expect(stored.openai).toEqual({ type: "api_key", key: "synthetic-xuanwu-own-key" });
    expect(stored.anthropic).toEqual(source.anthropic);
    expect(stored["github-copilot"]).toEqual(source["github-copilot"]);
    expect(stored.broken).toBeUndefined();
    expect((await stat(authPath(database))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(piDir, "auth.json"), "utf8")).toBe(sourceBefore);

    const audit = database.sqlite.query<{ payload_json: string; result_json: string }, []>(
      "select payload_json, result_json from pi_action_events where event_type='provider_credentials_imported'"
    ).all();
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0]!.result_json)).toEqual(body);
    expect(JSON.stringify(audit)).not.toContain("synthetic");

    // 再导一次：全部跳过，不改动
    const again = await (await router.handle(importRequest("::1"))).json();
    expect(again).toEqual({ imported: [], skipped: ["anthropic", "openai", "github-copilot"], invalid: ["broken", "not-object"] });
  });

  test("远程访问 403：非 loopback 对端、网关转发的远程地址、无法确定对端", async () => {
    const { database, piDir, router } = await fixture();
    await writeJson(join(piDir, "auth.json"), { anthropic: { type: "api_key", key: "synthetic-remote" } });
    for (const request of [
      importRequest("192.168.1.20"),
      importRequest("100.64.0.7"),
      importRequest("127.0.0.1", "192.168.1.20"),
      importRequest(null)
    ]) {
      expect((await router.handle(request)).status).toBe(403);
    }
    await expect(readFile(authPath(database), "utf8")).rejects.toThrow();
    // 不信任远程对端伪造的转发头
    expect((await router.handle(importRequest("192.168.1.20", "127.0.0.1"))).status).toBe(403);
  });

  test("源文件不存在 404、不是 JSON 对象 422", async () => {
    const { piDir, router } = await fixture();
    expect((await router.handle(importRequest("127.0.0.1"))).status).toBe(404);
    await mkdir(piDir, { recursive: true });
    await writeFile(join(piDir, "auth.json"), "not json");
    expect((await router.handle(importRequest("127.0.0.1"))).status).toBe(422);
    await writeJson(join(piDir, "auth.json"), ["synthetic"]);
    expect((await router.handle(importRequest("127.0.0.1"))).status).toBe(422);
  });
});
