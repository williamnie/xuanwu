import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type RunnerDatabase } from "../../db/database.ts";
import { createRemoteNode, getRemoteNode } from "../../db/repositories/nodes.ts";
import { createProject, getProject } from "../../db/repositories/projects.ts";
import { remoteProjectCwd } from "../../nodes/projectLocation.ts";
import { NodeAgent, NodeAgentFatalError } from "../../nodes/agent.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { useDatabaseCleanup } from "../../testing/harness.ts";
import { recordRequestPeerAddress } from "../peerAddress.ts";
import { createRouter } from "../router.ts";
import { createRequestHandler } from "../server.ts";
import { registerNodesRoutes } from "./nodesApi.ts";

const ADMIN_TOKEN = "admin-token";
const trackDatabase = useDatabaseCleanup();
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function createHub() {
  const root = await mkdtemp(join(tmpdir(), "xuanwu-nodes-api-"));
  cleanups.push(() => rm(root, { force: true, recursive: true }));
  const database = await openDatabase({ stateDir: join(root, "state") }).then(trackDatabase);
  const hub = new NodeHub();
  const router = createRouter();
  registerNodesRoutes(router, { database, heartbeatMs: 50, hub });
  return { database, hub, root, router };
}

async function startHub(): Promise<{ baseUrl: string; database: RunnerDatabase; hub: NodeHub; root: string }> {
  const { database, hub, root, router } = await createHub();
  const handle = createRequestHandler(router, ADMIN_TOKEN);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, bunServer) => {
      recordRequestPeerAddress(request, bunServer);
      return handle(request);
    }
  });
  cleanups.push(() => server.stop(true));
  return { baseUrl: `http://127.0.0.1:${server.port}`, database, hub, root };
}

async function adminFetch(baseUrl: string, path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "content-type": "application/json", ...init.headers }
  });
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await Bun.sleep(10);
  }
}

describe("nodes API", () => {
  test("rename and rotation preserve the node and projects while replacing its live credentials", async () => {
    const { baseUrl, database, hub, root } = await startHub();
    const { node, token } = createRemoteNode(database, { name: "laptop" });
    const project = createProject(database, { id: "remote", cwd: remoteProjectCwd(node.id, root) });
    const agent = new NodeAgent({ allowedRoots: [root], hubUrl: baseUrl, log: () => {}, token });
    const running = agent.run().catch(error => error);
    cleanups.push(async () => { agent.stop(); await running; });
    await waitFor(() => hub.isOnline(node.id));

    const renamed = await adminFetch(baseUrl, `/api/nodes/${node.id}`, { method: "PATCH", body: JSON.stringify({ name: "  工作室  " }) });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ node: { id: node.id, name: "工作室", online: true } });
    const hello = await fetch(`${baseUrl}/api/nodes/agent/hello`, {
      method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ protocol: 1, allowed_roots: [root] })
    });
    expect(await hello.json()).toMatchObject({ node_id: node.id, name: "工作室" });
    const before = getRemoteNode(database, node.id)!;
    const rotated = await adminFetch(baseUrl, `/api/nodes/${node.id}/rotate-token`, { method: "POST" });
    expect(rotated.status).toBe(200);
    expect(rotated.headers.get("cache-control")).toBe("no-store");
    const result = await rotated.json() as { node: Record<string, unknown>; token: string };
    expect(result.token).toStartWith("xwn_");
    expect(result.token).not.toBe(token);
    expect(result.node).toMatchObject({ id: node.id, name: "工作室", online: false, info: before.info, created_at: before.created_at });
    expect(result.node).not.toHaveProperty("token_hash");
    expect(hub.isOnline(node.id)).toBe(false);
    expect(await running).toBeInstanceOf(NodeAgentFatalError);
    for (const [path, method, body] of [["stream", "GET", undefined], ["hello", "POST", '{"protocol":1}'], ["messages", "POST", '{"messages":[]}']] as const) {
      expect((await fetch(`${baseUrl}/api/nodes/agent/${path}`, { method, body, headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    }
    expect(getProject(database, project.id)).toEqual(project);
    const listed = await (await adminFetch(baseUrl, "/api/nodes")).text();
    expect(listed).toContain("工作室");
    expect(listed).not.toContain(result.token);
    expect(listed).not.toContain("token_hash");

    const replacement = new NodeAgent({ allowedRoots: [root], hubUrl: baseUrl, log: () => {}, token: result.token });
    const reconnected = replacement.run();
    cleanups.push(async () => { replacement.stop(); await reconnected.catch(() => {}); });
    await waitFor(() => hub.isOnline(node.id));
    expect(await hub.request(node.id, "path.check", { path: root })).toMatchObject({ path: await realpath(root) });
    expect(getProject(database, project.id)).toEqual(project);
  });

  test("node edits require admin auth, validate names and reject missing or revoked nodes", async () => {
    const { baseUrl, database } = await startHub();
    const { node, token } = createRemoteNode(database, { name: "laptop" });
    for (const [path, method] of [[`/api/nodes/${node.id}`, "PATCH"], [`/api/nodes/${node.id}/rotate-token`, "POST"]]) {
      for (const authorization of ["", `Bearer ${token}`]) {
        expect((await fetch(`${baseUrl}${path}`, { method, headers: { authorization }, body: '{"name":"changed"}' })).status).toBe(401);
      }
    }
    for (const name of [null, 42, {}, [], "", "  ", "a".repeat(65)]) {
      expect((await adminFetch(baseUrl, `/api/nodes/${node.id}`, { method: "PATCH", body: JSON.stringify({ name }) })).status).toBe(400);
    }
    expect(getRemoteNode(database, node.id)?.name).toBe("laptop");
    expect((await adminFetch(baseUrl, `/api/nodes/${node.id}`, { method: "PATCH", body: JSON.stringify({ name: "a".repeat(64) }) })).status).toBe(200);
    await adminFetch(baseUrl, `/api/nodes/${node.id}`, { method: "DELETE" });
    for (const id of [node.id, "missing"]) {
      expect((await adminFetch(baseUrl, `/api/nodes/${id}`, { method: "PATCH", body: '{"name":"changed"}' })).status).toBe(404);
      expect((await adminFetch(baseUrl, `/api/nodes/${id}/rotate-token`, { method: "POST" })).status).toBe(404);
    }
  });

  test.each(["hello", "messages"])("rotation rejects an old-token %s request waiting for its body", async (channel) => {
    const { database, router, hub } = await createHub();
    const { node, token } = createRemoteNode(database, { name: "laptop" });
    let finishBody!: (value: unknown) => void;
    const request = new Request(`http://localhost/api/nodes/agent/${channel}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    Object.defineProperty(request, "json", { value: () => new Promise(resolve => { finishBody = resolve; }) });
    let received = false;
    hub.onHello(() => { received = true; });
    hub.onAppEvent(() => { received = true; });
    const pending = router.handle(request);
    expect(typeof finishBody).toBe("function");
    expect((await router.handle(new Request(`http://localhost/api/nodes/${node.id}/rotate-token`, { method: "POST" }))).status).toBe(200);
    finishBody(channel === "hello" ? { protocol: 1 } : { messages: [{ type: "event", runRef: "app", seq: 1, event: {} }] });
    expect((await pending).status).toBe(401);
    expect(received).toBe(false);
    expect(getRemoteNode(database, node.id)?.last_seen_at).toBe("");
  });

  test.each(["connect", "heartbeat"] as const)("keeps the node connected during SQLite contention at %s and persists the next heartbeat", async (phase) => {
    const { database, hub, router } = await createHub();
    const { node, token } = createRemoteNode(database, { name: "contended-node" });
    const blocker = new Database(database.path);
    const controller = new AbortController();
    let locked = false;
    let cancelStream: (() => Promise<void>) | undefined;
    try {
      if (phase === "connect") {
        blocker.run("begin immediate");
        locked = true;
      }
      const response = await router.handle(new Request("http://localhost/api/nodes/agent/stream", {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4_000)])
      }));
      expect(response.status).toBe(200);
      expect(hub.isOnline(node.id)).toBe(true);
      const reader = response.body!.getReader();
      cancelStream = () => reader.cancel();
      await reader.read();
      if (!locked) {
        blocker.run("begin immediate");
        locked = true;
      }
      const lastSeen = getRemoteNode(database, node.id)!.last_seen_at;
      // 收到锁冲突期间的心跳后，继续验证 API 可用且连接没有被清除。
      const heartbeat = await reader.read();
      expect(new TextDecoder().decode(heartbeat.value)).toContain(": heartbeat");
      expect(getRemoteNode(database, node.id)!.last_seen_at).toBe(lastSeen);
      expect(hub.isOnline(node.id)).toBe(true);
      expect((await router.handle(new Request("http://localhost/api/nodes"))).status).toBe(200);
      blocker.run("rollback");
      locked = false;
      await waitFor(() => getRemoteNode(database, node.id)!.last_seen_at !== lastSeen);
    } finally {
      if (locked) blocker.run("rollback");
      blocker.close();
      await cancelStream?.();
      controller.abort();
      hub.disconnect(node.id);
    }
  });

  test.each(["connect", "heartbeat"] as const)("cleans up the node after a non-contention storage error at %s", async (phase) => {
    const { database, hub, router } = await createHub();
    const { node, token } = createRemoteNode(database, { name: "readonly-node" });
    const controller = new AbortController();
    let cancelStream: (() => Promise<void>) | undefined;
    try {
      if (phase === "connect") database.sqlite.run("pragma query_only=on");
      const response = await router.handle(new Request("http://localhost/api/nodes/agent/stream", {
        headers: { authorization: `Bearer ${token}` }, signal: controller.signal
      }));
      if (phase === "connect") {
        expect(response.status).toBe(500);
        expect(hub.isOnline(node.id)).toBe(false);
      } else {
        expect(response.status).toBe(200);
        const reader = response.body!.getReader();
        cancelStream = () => reader.cancel();
        await reader.read();
        database.sqlite.run("pragma query_only=on");
        await waitFor(() => !hub.isOnline(node.id));
      }
      expect((await router.handle(new Request("http://localhost/api/nodes"))).status).toBe(200);
    } finally {
      database.sqlite.run("pragma query_only=off");
      await cancelStream?.();
      controller.abort();
      hub.disconnect(node.id);
    }
  });

  test("admin endpoints require the global token and never return the token hash", async () => {
    const { baseUrl } = await startHub();
    expect((await fetch(`${baseUrl}/api/nodes`)).status).toBe(401);
    const created = await adminFetch(baseUrl, "/api/nodes", { body: JSON.stringify({ name: "laptop" }), method: "POST" });
    expect(created.status).toBe(201);
    const body = await created.json() as { node: Record<string, unknown>; token: string };
    expect(body.token).toStartWith("xwn_");
    expect(body.node).not.toHaveProperty("token_hash");
    // 节点密钥不能当作管理凭据使用。
    const asNode = await fetch(`${baseUrl}/api/nodes`, { headers: { authorization: `Bearer ${body.token}` } });
    expect(asNode.status).toBe(401);
  });

  test("a node connects, reports itself and answers path checks within its allowed roots", async () => {
    const { baseUrl, hub, root } = await startHub();
    const allowed = join(root, "code");
    await mkdir(join(allowed, "repo"), { recursive: true });
    await mkdir(join(root, "outside"), { recursive: true });
    const { node, token } = await (await adminFetch(baseUrl, "/api/nodes", {
      body: JSON.stringify({ name: "laptop" }), method: "POST"
    })).json() as { node: { id: string }; token: string };

    const agent = new NodeAgent({
      allowedRoots: [allowed],
      hubUrl: baseUrl,
      info: () => ({ hostname: "laptop", os: "linux", providers: [], version: "0.0.1-old" }),
      log: () => {},
      token
    });
    const running = agent.run();
    cleanups.push(async () => {
      agent.stop();
      await running.catch(() => {});
    });
    await waitFor(() => hub.isOnline(node.id));

    const listed = await (await adminFetch(baseUrl, "/api/nodes")).json() as { nodes: Array<Record<string, unknown>> };
    expect(listed.nodes).toHaveLength(1);
    // 节点上报的版本与中心不同即提示升级。
    expect(listed.nodes[0]).toMatchObject({ id: node.id, last_remote_addr: "127.0.0.1", online: true, private_network: true, version_mismatch: true });
    expect((listed.nodes[0]!.info as { allowed_roots: string[] }).allowed_roots).toEqual([allowed]);

    expect(await hub.request(node.id, "path.check", { path: join(allowed, "repo") })).toMatchObject({ path: expect.stringContaining("repo") });
    await expect(hub.request(node.id, "path.check", { path: join(root, "outside") })).rejects.toThrow("outside the node's allowed roots");
    await expect(hub.request(node.id, "path.check", { path: join(allowed, "repo", "..", "..", "outside") })).rejects.toThrow("outside");
    await expect(hub.request(node.id, "no.such.method", {})).rejects.toThrow("unknown method");
  });

  test("revoking a node disconnects it and its agent stops with a fatal error", async () => {
    const { baseUrl, hub } = await startHub();
    const { node, token } = await (await adminFetch(baseUrl, "/api/nodes", {
      body: JSON.stringify({ name: "laptop" }), method: "POST"
    })).json() as { node: { id: string }; token: string };
    const agent = new NodeAgent({ allowedRoots: [], hubUrl: baseUrl, log: () => {}, token });
    const running = agent.run();
    cleanups.push(() => agent.stop());
    await waitFor(() => hub.isOnline(node.id));

    expect((await adminFetch(baseUrl, `/api/nodes/${node.id}`, { method: "DELETE" })).status).toBe(200);
    expect(hub.isOnline(node.id)).toBe(false);
    await expect(running).rejects.toBeInstanceOf(NodeAgentFatalError);
    expect((await adminFetch(baseUrl, "/api/nodes")).json()).resolves.toEqual({ nodes: [] });
  });

  test("herdr install is relayed to the node; offline, outdated and managed callers are refused", async () => {
    const { baseUrl, database, hub } = await startHub();
    const path = (id: string) => `/api/nodes/${id}/providers/claude/herdr-install`;
    const connect = async (name: string, handlers = {}) => {
      const { node, token } = createRemoteNode(database, { name });
      const agent = new NodeAgent({ allowedRoots: [], handlers, hubUrl: baseUrl, log: () => {}, token });
      const running = agent.run().catch(error => error);
      cleanups.push(async () => { agent.stop(); await running; });
      await waitFor(() => hub.isOnline(node.id));
      return node.id;
    };
    const starts: string[] = [];
    const view = { needed: true, install: { bin: "herdr", state: "running" } };
    const current = await connect("new", {
      "provider.herdr_install": async () => { starts.push("start"); return view; },
      "provider.herdr_install_status": async () => view
    });
    expect((await adminFetch(baseUrl, path(current), { method: "POST", headers: { "x-xuanwu-managed-execution": "1" } })).status).toBe(403);
    expect(starts).toEqual([]);
    expect(await (await adminFetch(baseUrl, path(current), { method: "POST" })).json()).toEqual(view);
    expect(await (await adminFetch(baseUrl, path(current))).json()).toEqual(view);
    expect(starts).toEqual(["start"]);

    expect((await adminFetch(baseUrl, path(await connect("old")), { method: "POST" })).status).toBe(409);
    const offline = createRemoteNode(database, { name: "offline" }).node.id;
    expect((await adminFetch(baseUrl, path(offline), { method: "POST" })).status).toBe(409);
    expect((await adminFetch(baseUrl, path("missing"))).status).toBe(404);
  });

  test("rejects unknown node tokens on every agent channel", async () => {
    const { baseUrl } = await startHub();
    const headers = { authorization: "Bearer xwn_unknown", "content-type": "application/json" };
    expect((await fetch(`${baseUrl}/api/nodes/agent/stream`, { headers })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/nodes/agent/hello`, { body: "{}", headers, method: "POST" })).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/nodes/agent/messages`, { body: "{\"messages\":[]}", headers, method: "POST" })).status).toBe(401);
  });
});
