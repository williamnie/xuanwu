import { expect, test } from "bun:test";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { searchProjectReferences } from "../http/projects/projectReferences.ts";
import { withRemoteReferencePrompt } from "../http/projects/remoteReferencePrompt.ts";
import { installCoreNodeReadProxy } from "./coreNodeReadProxy.ts";
import { remoteProjectCwd } from "./projectLocation.ts";
import { adminFetch, TEST_ADMIN_TOKEN, useTestNodeHub, waitUntil } from "../../test-support/nodes/testing.ts";
import { insertIssue, insertProject } from "../testing/harness.ts";
import { issueIDToWorkID } from "../domain/work/issueAdapter.ts";

const startNodeHub = useTestNodeHub();
async function fixture() {
  const f = await startNodeHub();
  const repo = await realpath(join(f.allowed, "repo"));
  await mkdir(join(repo, "src", "nested"), { recursive: true });
  await mkdir(join(repo, "ignored"));
  await mkdir(join(repo, "node_modules"));
  await writeFile(join(repo, ".gitignore"), "ignored\n");
  await writeFile(join(repo, "src", "node.txt"), "节点内容\nsecond line\n");
  await writeFile(join(repo, "src", "nested", "other.txt"), "nested");
  for (const path of ["ignored/hidden", "node_modules/hidden", ".hidden"]) await writeFile(join(repo, path), "hidden");
  const created = await adminFetch(f.baseUrl, "/api/projects", {
    method: "POST", body: JSON.stringify({ id: "references", cwd: repo, node_id: f.nodeId, provider: "codex" })
  });
  expect(created.status).toBe(201);
  return { ...f, repo, cwd: remoteProjectCwd(f.nodeId, repo) };
}
const reference = [{ type: "file", path: "src/node.txt" }];
const audit = () => ({ actor: { id: "reference-test", kind: "user" }, event_id: crypto.randomUUID(),
  correlation_id: "reference-test", occurred_at: new Date().toISOString(), reason: "test task reference" });

test("local Work writes keep rejecting the remote-only references field", async () => {
  const f = await fixture();
  insertProject(f.database, "local-references", { cwd: f.repo });
  const id = insertIssue(f.database, { project_id: "local-references", status: "triage", title: "local" });
  for (const [method, path] of [["POST", "/api/works"], ["PATCH", `/api/works/${encodeURIComponent(issueIDToWorkID(id))}`]]) {
    const response = await adminFetch(f.baseUrl, path!, { method, body: JSON.stringify({ audit: audit(), goal: "local", references: reference,
      ...(method === "POST" ? { project_id: "local-references" } : {}) }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: "Unsupported fields: references" });
  }
});

test("direct Work create and edit persist node reference content; offline saves do not mutate Work", async () => {
  const f = await fixture();
  const createBody = () => ({ audit: audit(), project_id: "references", goal: "任务目标", status: "triage", references: reference });
  const create = await adminFetch(f.baseUrl, "/api/works", { method: "POST", body: JSON.stringify(createBody()) });
  expect(create.status).toBe(201);
  const created = (await create.json() as { work: { id: string; revision: number; goal: string } }).work;
  expect(created.goal).toContain("节点内容");
  await writeFile(join(f.repo, "src", "node.txt"), "编辑时的节点内容\n");
  const path = `/api/works/${encodeURIComponent(created.id)}`;
  const editBody = { audit: audit(), expected_revision: created.revision, goal: "修改任务目标", references: reference };
  const update = await adminFetch(f.baseUrl, path, { method: "PATCH", body: JSON.stringify(editBody) });
  expect(update.status).toBe(200);
  const updated = (await update.json() as { work: { revision: number; goal: string } }).work;
  expect(updated.goal).toContain("编辑时的节点内容");
  expect(updated.goal).not.toContain("second line");
  f.agent.stop();
  await waitUntil(() => !f.hub.isOnline(f.nodeId));
  const count = () => f.database.sqlite.query<{ n: number }, []>("select count(*) as n from issues").get()!.n;
  const before = count();
  for (const [method, url, body] of [
    ["POST", "/api/works", createBody()],
    ["PATCH", path, { ...editBody, audit: audit(), expected_revision: updated.revision }]
  ] as const) {
    const response = await adminFetch(f.baseUrl, url, { method, body: JSON.stringify(body) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ message: expect.stringContaining("离线") });
  }
  expect(count()).toBe(before);
  const detail = await (await adminFetch(f.baseUrl, path)).json() as { work: { revision: number; goal: string } };
  expect(detail.work).toMatchObject(updated);
});

test("remote reference HTTP search uses node ignore rules, limits, query and folder counts", async () => {
  const f = await fixture();
  await symlink("/etc", join(f.repo, "escape"));
  const response = await adminFetch(f.baseUrl, "/api/projects/references/references/search?type=all");
  expect(response.status).toBe(200);
  const result = await response.json() as { files: Array<{ path: string }>; folders: unknown[] };
  expect(result.files.map(item => item.path)).toEqual(["src/nested/other.txt", "src/node.txt"]);
  expect(result.folders).toEqual([{ type: "folder", path: "src", file_count: 2 }, { type: "folder", path: "src/nested", file_count: 1 }]);
  expect(await searchProjectReferences(f.cwd, { type: "file", query: "NODE.TXT", limit: 1 })).toMatchObject({
    files: [{ path: "src/node.txt", size_bytes: Buffer.byteLength("节点内容\nsecond line\n") }], folders: []
  });
  await expect(searchProjectReferences(remoteProjectCwd(f.nodeId, "/etc"), {})).rejects.toThrow("allowed roots");
});

test("selected references reach remote session creation, continuation and task drafts", async () => {
  const f = await fixture();
  const post = (path: string, body: object) => adminFetch(f.baseUrl, path, { method: "POST", body: JSON.stringify(body) });
  expect((await post("/api/sessions", { project_id: "references", prompt: "read", references: reference })).status).toBe(201);
  expect(f.fake.createdSessions[0]!.prompt).toContain("节点内容");
  expect(f.fake.createdSessions[0]!.prompt).toContain('"path":"src/node.txt"');
  expect((await post("/api/sessions/codex:chat-1/messages", { prompt: "again", references: reference })).status).toBe(201);
  expect(f.fake.sessionMessages[0]!.prompt).toContain("节点内容");
  const draft = await post("/api/commands", { command: { name: "issue", args: { project_id: "references", prompt: "task" } }, references: reference });
  expect(draft.status).toBe(200);
  expect((await draft.json() as { issue: { description: string } }).issue.description).toContain("节点内容");
});

test("remote reference reads remain bounded and reject escapes; local prompts remain unchanged", async () => {
  const f = await fixture();
  await symlink("/etc/passwd", join(f.repo, "escape"));
  for (const path of ["../outside", "/etc/passwd", "escape", ".env"]) {
    await expect(withRemoteReferencePrompt(f.cwd, "read", [{ type: "file", path }])).rejects.toThrow();
  }
  await writeFile(join(f.repo, "long.txt"), "line\n".repeat(1000));
  const prompt = await withRemoteReferencePrompt(f.cwd, "read", [{ type: "file", path: "long.txt" }]);
  expect(prompt).toContain('"truncated":true');
  expect(prompt.length).toBeLessThan(2000);
  await expect(withRemoteReferencePrompt(f.cwd, "read", Array(9).fill(reference[0]))).rejects.toThrow("8");
  expect(await withRemoteReferencePrompt(f.repo, "local", reference)).toBe("local");
  await writeFile(join(f.repo, ".gitignore"), "x".repeat(65_537));
  await expect(searchProjectReferences(f.cwd, {})).rejects.toThrow("64 KiB");
});

test("Core proxy supports references and offline HTTP responses are explicit", async () => {
  const f = await fixture();
  const uninstall = installCoreNodeReadProxy({ coreAddr: f.baseUrl, authToken: () => TEST_ADMIN_TOKEN });
  try {
    expect((await searchProjectReferences(f.cwd, { type: "file" })).files).toHaveLength(2);
    expect(await withRemoteReferencePrompt(f.cwd, "read", reference)).toContain("节点内容");
    f.agent.stop();
    await waitUntil(() => !f.hub.isOnline(f.nodeId));
    const response = await adminFetch(f.baseUrl, "/api/projects/references/references/search?type=file");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ message: expect.stringContaining("离线") });
    await expect(withRemoteReferencePrompt(f.cwd, "read", reference)).rejects.toThrow("离线");
  } finally { uninstall(); }
});
