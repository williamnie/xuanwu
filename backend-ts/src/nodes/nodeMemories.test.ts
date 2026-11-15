import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useNodeHubProcesses, waitUntil } from "../../test-support/nodes/testing.ts";
import { createRemoteNode } from "../db/repositories/nodes.ts";
import { NodeAgent } from "./agent.ts";
import { NodeHub, NodeOfflineError } from "./hub.ts";
import { nodeExecutionHandlers } from "./nodeExecutor.ts";

const { tempDir, startHub } = useNodeHubProcesses();
const stops: Array<() => Promise<void>> = [];
afterEach(async () => { while (stops.length) await stops.pop()!(); });
const api = () => import("./remoteMemories.ts");

async function fixture() {
  const { root, allowed, database } = await tempDir();
  const home = join(root, "node-home");
  const codex = join(home, ".codex/memories");
  const claude = join(home, ".claude/projects/-example/memory");
  await mkdir(codex, { recursive: true });
  await mkdir(claude, { recursive: true });
  const { hub, baseUrl } = startHub(database, 0);
  const { node, token } = createRemoteNode(database, { name: "memory-node" });
  const agent = new NodeAgent({ allowedRoots: [allowed], hubUrl: baseUrl, token, log: () => {},
    handlers: nodeExecutionHandlers(() => ({}), { memorySources: { home } }),
    info: () => ({ hostname: "memory-node", os: "linux", providers: [], version: "test" }) });
  const running = agent.run().catch(() => {});
  stops.push(async () => { agent.stop(); await running; });
  await waitUntil(() => hub.isOnline(node.id));
  return { hub, nodeId: node.id, codex, claude, database };
}

test("hub obtains node Codex and Claude candidates with hashes, without database writes", async () => {
  const f = await fixture();
  await writeFile(join(f.codex, "memory_summary.md"), "v1\n## User preferences\n- Prefer concise answers\n");
  await writeFile(join(f.claude, "project.md"), "---\ntype: project\n---\nUse local fixtures\n");
  const result = await (await api()).scanNodeMemories(f.hub, f.nodeId);
  expect(result.truncated).toBe(false);
  expect(result.candidates).toHaveLength(2);
  expect(result.candidates[0]).toMatchObject({ origin: "codex", kind: "user_preference", content: "Prefer concise answers",
    file: join(f.codex, "memory_summary.md"), content_hash: createHash("sha256").update("Prefer concise answers").digest("hex") });
  expect(result.candidates[1]).toMatchObject({ origin: "claude_code", kind: "decision", content: "Use local fixtures", file: join(f.claude, "project.md") });
  expect(f.database.sqlite.query("select count(*) as n from pi_memory_import_candidates").get()).toEqual({ n: 0 });
});

test("secrets from both sources are filtered before returning", async () => {
  const f = await fixture();
  await writeFile(join(f.codex, "memory_summary.md"), "## General Tips\n- password=very-secret-value\n- Keep tests isolated\n");
  await writeFile(join(f.claude, "secret.md"), "Bearer abcdefghijklmnopqrstuvwxyz");
  const result = await (await api()).scanNodeMemories(f.hub, f.nodeId);
  expect(result.candidates.map(c => c.content)).toEqual(["Keep tests isolated"]);
  expect(result.truncated).toBe(false);
});

for (const count of [2000, 2001]) test(`caps ${count} safe candidates accurately after filtering`, async () => {
  const f = await fixture();
  await writeFile(join(f.codex, "memory_summary.md"), "## General Tips\n- password=very-secret-value\n" + Array.from({ length: count }, (_, i) => `- Safe workflow number ${i}\n`).join(""));
  const result = await (await api()).scanNodeMemories(f.hub, f.nodeId);
  expect(result.candidates).toHaveLength(2000);
  expect(result.truncated).toBe(count > 2000);
});

test("node rejects incompatible request versions", async () => {
  const f = await fixture();
  await expect(f.hub.request(f.nodeId, "memory.scan", { version: 999 })).rejects.toThrow("需升级节点");
});

for (const old of ["unknown", "version"]) test(`old node ${old} response requests upgrade`, async () => {
  const { scanNodeMemories } = await api();
  const hub = new NodeHub();
  const detach = hub.attach("old", { close() {}, write(frame) {
    const command = JSON.parse(frame.replace(/^data: /, ""));
    queueMicrotask(() => hub.receive("old", [old === "unknown"
      ? { type: "res", id: command.id, ok: false, error: "unknown method: memory.scan" }
      : { type: "res", id: command.id, ok: true, result: { version: 999, candidates: [], truncated: false } }]));
    return true;
  } });
  try { await expect(scanNodeMemories(hub, "old")).rejects.toThrow("需升级节点"); }
  finally { detach(); }
});

test("offline node remains an offline error", async () => {
  await expect((await api()).scanNodeMemories(new NodeHub(), "offline")).rejects.toBeInstanceOf(NodeOfflineError);
});
