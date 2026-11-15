import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../../testing/harness.ts";
import { createRemoteNode } from "../../db/repositories/nodes.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { memoryImportContentHash } from "../../pi/memory/memoryImport.ts";
import { createRouter } from "../router.ts";
import { registerPiMemoryPageRoutes } from "./piMemoryPageApi.ts";

const openDatabase = useTestDatabase("memory-machines-");
const tempDir = useTempDirs("memory-machines-home-");
async function fixture() {
  const database = await openDatabase();
  const home = await tempDir();
  await mkdir(join(home, ".codex/memories"), { recursive: true });
  await writeFile(join(home, ".codex/memories/memory_summary.md"), "v1\n## User preferences\n- 本机偏好\n");
  const nodeHub = new NodeHub();
  const router = createRouter();
  registerPiMemoryPageRoutes(router, { database, localSkillHomeDir: home, nodeHub });
  const call = async (path = "scan") => {
    const response = await router.handle(new Request(`http://localhost/api/pi/memory/import/${path}`, { method: path === "scan" ? "POST" : "GET" }));
    expect(response.status).toBe(200);
    return response.json() as Promise<any>;
  };
  function node(name: string, contents: string[], error = "") {
    const { node } = createRemoteNode(database, { name });
    const detach = nodeHub.attach(node.id, {
      close() {},
      write(frame) {
        const command = JSON.parse(frame.slice(6));
        queueMicrotask(() => nodeHub.receive(node.id, [error
          ? { type: "res", id: command.id, ok: false, error }
          : { type: "res", id: command.id, ok: true, result: { version: 1, truncated: false, candidates: contents.map(content => ({
            origin: "codex", file: "/remote/memory.md", section: "偏好", project: "", kind: "user_preference", content,
            content_hash: memoryImportContentHash(content)
          })) } }]));
        return true;
      }
    });
    return { ...node, detach };
  }
  return { database, home, call, node };
}

test("scan includes local and online nodes, deduplicates across machines and isolates old/offline nodes", async () => {
  const f = await fixture();
  const good = f.node("工作站", ["本机偏好", "节点偏好"]);
  const old = f.node("旧节点", [], "unknown method memory.scan");
  const offline = f.node("离线节点", []); offline.detach();
  const result = await f.call();
  expect(result.candidates).toHaveLength(2);
  expect(result.candidates.find((c: any) => c.content === "本机偏好")).toMatchObject({ machine: "local", machine_name: "本机" });
  expect(result.candidates.find((c: any) => c.content === "节点偏好")).toMatchObject({ machine: good.id, machine_name: "工作站" });
  expect(result.machines).toEqual(expect.arrayContaining([
    expect.objectContaining({ machine: "local", count: 1, errors: [] }),
    expect.objectContaining({ machine: good.id, count: 2, errors: [] }),
    expect.objectContaining({ machine: old.id, count: 0, errors: [expect.stringContaining("需升级节点")] }),
    expect.objectContaining({ machine: offline.id, count: 0, errors: [expect.stringContaining("离线")] })
  ]));
  good.detach(); old.detach();
  const retry = await f.call();
  expect(retry.candidates).toHaveLength(2);
  const listed = await f.call("candidates");
  expect(listed.candidates.find((c: any) => c.machine === good.id).machine_name).toBe("工作站");
});

test("first scanned machine remains owner on later duplicate scans; successful empty scans clean only that machine", async () => {
  const f = await fixture();
  const good = f.node("工作站", ["节点偏好"]);
  const first = await f.call();
  const original = first.candidates.find((c: any) => c.content === "节点偏好");
  await writeFile(join(f.home, ".codex/memories/memory_summary.md"), "v1\n## User preferences\n- 节点偏好\n");
  const again = await f.call();
  expect(again.candidates).toHaveLength(1);
  expect(again.candidates[0]).toMatchObject({ id: original.id, machine: good.id });
  good.detach();
  await writeFile(join(f.home, ".codex/memories/memory_summary.md"), "");
  expect((await f.call()).candidates).toHaveLength(1);
});
