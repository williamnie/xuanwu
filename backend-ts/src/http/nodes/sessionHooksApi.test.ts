import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { useTempDirs, useTestDatabase } from "../../testing/harness.ts";
import { createRemoteNode } from "../../db/repositories/nodes.ts";
import { recordAgentSessionReport } from "../../app/externalAgentSessions.ts";
import { EventBus } from "../../events/bus.ts";
import { NodeHub } from "../../nodes/hub.ts";
import { executeSessionHooks } from "../../nodes/sessionHooks.ts";
import { createRouter } from "../router.ts";
import { createRequestHandler } from "../server.ts";
import { registerAgentSessionRoutes } from "../app/agentSessionApi.ts";
import { scopedDevice, createDeviceToken, hashDeviceToken } from "../app/deviceTokens.ts";
import { registerNodesRoutes } from "./nodesApi.ts";
import { registerSessionHooksRoutes } from "./sessionHooksApi.ts";

const database = useTestDatabase("hook-api-db-");
const directory = useTempDirs("hook-api-home-");
const admin = "test-admin";
const auth = { authorization: `Bearer ${admin}` };
const installed = { installed: true, agents: ["claude", "codex"] };

test("重新安装把旧随机 hook token 换为本机归属前缀并吊销旧 token", async () => {
  const db = await database(), home = await directory();
  await mkdir(join(home, ".codex"));
  const legacy = createDeviceToken(db, "旧手动安装", "agent_report");
  executeSessionHooks("http://localhost:8001", "hooks.install", legacy.token, home);
  recordAgentSessionReport(db, legacy.device.id, { agent: "codex", session_id: "legacy-local", cwd: home, event: "stop", text: "old", at: new Date().toISOString() });
  const unrelated = createDeviceToken(db, "旧手动安装", "agent_report");
  recordAgentSessionReport(db, unrelated.device.id, { agent: "codex", session_id: "unrelated-local", cwd: home, event: "stop", text: "other", at: new Date().toISOString() });
  const router = createRouter();
  registerSessionHooksRoutes(router, { database: db, hub: new NodeHub(), local: async (method, token) => executeSessionHooks("http://localhost:8001", method, token, home) });
  const handle = createRequestHandler(router, admin, { database: db });
  const response = await handle(new Request("http://test/api/system/session-hooks", { method: "POST", headers: auth }));
  expect(response.status).toBe(200);
  const config = JSON.parse(await readFile(join(home, ".xuanwu/agent-hooks/config.json"), "utf8"));
  expect(scopedDevice(db, config.token)?.id).toStartWith("session-hook:local:");
  expect(scopedDevice(db, legacy.token)).toBeNull();
  const nextId = scopedDevice(db, config.token)!.id;
  expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(legacy.device.id)).toEqual({ replaced_by: nextId });
  expect(db.sqlite.query("select device_id from external_agent_sessions where id='codex:legacy-local'").get()).toEqual({ device_id: nextId });
  expect(db.sqlite.query("select device_id from external_agent_sessions where id='codex:unrelated-local'").get()).toEqual({ device_id: unrelated.device.id });
});

test("主节点保留已有设置和令牌，吊销后重新安装；手机、托管调用和仅有 cookie 的写请求被拒绝", async () => {
  const db = await database(), home = await directory();
  await mkdir(join(home, ".codex"));
  const existing = { hooks: { Stop: [{ hooks: [{ type: "command", command: "old" }] }] } };
  await writeFile(join(home, ".codex/hooks.json"), JSON.stringify(existing));
  const router = createRouter();
  registerSessionHooksRoutes(router, { database: db, hub: new NodeHub(),
    local: async (method, token) => executeSessionHooks("http://localhost:8001", method, token, home) });
  const handle = createRequestHandler(router, admin, { database: db });
  const call = (method: string, headers: Record<string, string> = auth) => handle(new Request("http://test/api/system/session-hooks", { method, headers }));
  expect((await call("POST", { authorization: `Bearer ${createDeviceToken(db, "手机").token}` })).status).toBe(403);
  expect((await call("POST", { ...auth, "x-xuanwu-managed-execution": "1" })).status).toBe(403);
  expect((await call("POST", { cookie: `xuanwu_token=${admin}` })).status).toBe(403);
  expect(await (await call("GET")).json()).toMatchObject({ installed: false });
  expect(await (await call("POST")).json()).toEqual(installed);
  const config = () => readFile(join(home, ".xuanwu/agent-hooks/config.json"), "utf8");
  const first = await config();
  expect(await (await call("POST")).json()).toEqual(installed);
  expect(await config()).toBe(first);
  expect(JSON.parse(await readFile(join(home, ".codex/hooks.json"), "utf8")).hooks.Stop[0]).toEqual(existing.hooks.Stop[0]);
  const revokedId = scopedDevice(db, JSON.parse(first).token)!.id;
  recordAgentSessionReport(db, revokedId, {agent:"codex",session_id:"previously-revoked",event:"stop",text:"old",at:new Date().toISOString()});
  db.sqlite.run("update app_devices set revoked_at='revoked' where scope='agent_report'");
  expect(await (await call("GET")).json()).toMatchObject({ installed: false });
  expect(await (await call("POST")).json()).toEqual(installed);
  expect(await config()).not.toBe(first);
  expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(revokedId)).toEqual({replaced_by:""});
  expect(db.sqlite.query("select device_id from external_agent_sessions where id='codex:previously-revoked'").get()).toEqual({device_id:revokedId});
});

test("远程按钮经节点通道安装，实际 hook 用专属令牌向同一 hub 上报，移除节点后失效", async () => {
  const db = await database(), home = await directory(), hub = new NodeHub();
  await mkdir(join(home, ".codex"));
  const router = createRouter();
  registerNodesRoutes(router, { database: db, hub });
  registerAgentSessionRoutes(router, db, new EventBus());
  const handle = createRequestHandler(router, admin, { database: db });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  const origin = server.url.origin;
  const legacy = createDeviceToken(db, "remote legacy", "agent_report");
  executeSessionHooks(origin, "hooks.install", legacy.token, home);
  recordAgentSessionReport(db, legacy.device.id, { agent: "claude", session_id: "legacy-remote", cwd: home, event: "stop", text: "old", at: new Date().toISOString() });
  const { node, token } = createRemoteNode(db, { name: "hermes-test" });
  const path = `${origin}/api/nodes/${node.id}/session-hooks`;
  const count = () => db.sqlite.query("select count(*) as n from app_devices where revoked_at='' and scope='agent_report'").get() as { n: number };
  let child;
  try {
    expect((await fetch(path, { method: "POST", headers: auth })).status).toBe(409);
    expect(count().n).toBe(1);
    // 子进程拥有自己的 home，实际使用节点内置 handler 和持续连接，不会修改测试机的配置。
    const module = new URL("../../nodes/agent.ts", import.meta.url).href;
    const code = `import { NodeAgent } from ${JSON.stringify(module)};
      import { homedir } from 'node:os'; if (homedir() !== process.env.TEST_HOOK_HOME) throw Error('isolated home required');
      await new NodeAgent({ allowedRoots:[homedir()], hubUrl:process.env.TEST_HUB, token:process.env.TEST_NODE_TOKEN }).run();`;
    child = Bun.spawn([process.execPath, "-e", code], { env: { ...process.env, HOME: home, TEST_HOOK_HOME: home, TEST_HUB: origin, TEST_NODE_TOKEN: token }, stdout: "ignore", stderr: "inherit" });
    for (let i = 0; !hub.isOnline(node.id) && i < 200; i++) await Bun.sleep(10);
    expect(hub.isOnline(node.id)).toBe(true);
    expect(await (await fetch(path, { method: "POST", headers: auth })).json()).toEqual(installed);
    expect(await (await fetch(path, { headers: auth })).json()).toEqual(installed);
    expect(count().n).toBe(1);
    const dir = join(home, ".xuanwu/agent-hooks");
    const cfg = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
    expect(cfg.hub).toBe(origin);
    expect(scopedDevice(db, cfg.token)?.scope).toBe("agent_report");
    const nextId = scopedDevice(db, cfg.token)!.id;
    expect(nextId).toStartWith(`session-hook:${node.id}:`);
    expect(scopedDevice(db, legacy.token)).toBeNull();
    expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(legacy.device.id)).toEqual({ replaced_by: nextId });
    expect(db.sqlite.query("select device_id from external_agent_sessions where id='claude:legacy-remote'").get()).toEqual({ device_id: nextId });
    const run = Bun.spawn([Bun.which("node")!, join(dir, "session-hook.mjs"), "codex"], {
      env: { ...process.env, HOME: home, XUANWU_AGENT_HOOK_DIR: dir, XUANWU_MANAGED_EXECUTION: "" },
      stdin: new Blob([JSON.stringify({ hook_event_name: "Stop", session_id: "remote-test", last_assistant_message: "ok" })])
    });
    expect(await run.exited).toBe(0);
    const turn = () => db.sqlite.query("select final_message as assistant_text from agent_turns where provider='codex' and origin='desktop_hook' and session_id='remote-test'").get();
    for (let i = 0; !turn() && i < 200; i++) await Bun.sleep(10);
    expect(turn()).toEqual({ assistant_text: "ok" });
    expect((await fetch(`${origin}/api/nodes/${node.id}`, { method: "DELETE", headers: auth })).status).toBe(200);
    expect(scopedDevice(db, cfg.token)).toBeNull();
  } finally {
    child?.kill();
    if (child) await child.exited;
    server.stop(true);
  }
});

test("旧版节点不签发令牌；安装中断只吊销本次签发的令牌", async () => {
  const db = await database(), router = createRouter(), hub = new NodeHub();
  const { node } = createRemoteNode(db, { name: "old" });
  registerNodesRoutes(router, { database: db, hub });
  let legacy = true;
  hub.attach(node.id, { close() {}, write: frame => {
    const cmd = JSON.parse(frame.slice(6));
    const status = !legacy && cmd.method === "hooks.status";
    hub.receive(node.id, [status ? { type: "res", id: cmd.id, ok: true, result: { complete: false, tokenHash: "", agents: ["claude"] } }
      : { type: "res", id: cmd.id, ok: false, error: legacy ? "unknown method: hooks.status" : "write failed" }]);
    return true;
  } });
  const post = () => router.handle(new Request(`http://test/api/nodes/${node.id}/session-hooks`, { method: "POST", headers: auth }));
  expect(await (await post()).json()).toMatchObject({ message: expect.stringContaining("升级") });
  expect(db.sqlite.query("select id from app_devices").all()).toHaveLength(0);
  legacy = false;
  expect((await post()).status).toBe(409);
  expect(db.sqlite.query("select id from app_devices where revoked_at=''").all()).toHaveLength(0);
});


test("install commit failure rolls back old revocations/backfill and revokes only the newly issued token", async () => {
  const db = await database(), router = createRouter(), legacy = createDeviceToken(db, "old", "agent_report");
  const sibling = createDeviceToken(db, "previous local hook", "agent_report", `session-hook:local:${crypto.randomUUID()}`);
  recordAgentSessionReport(db, legacy.device.id, { agent:"codex",session_id:"rollback-install",event:"stop",text:"old",at:new Date().toISOString() });
  db.sqlite.run("create trigger fail_session_rebind before update of device_id on external_agent_sessions begin select raise(abort,'test install rollback'); end");
  registerSessionHooksRoutes(router, {database:db,hub:new NodeHub(),local:async(method,token)=>({ complete:true,agents:["codex"],tokenHash:hashDeviceToken(method === "hooks.install" ? token! : legacy.token) })});
  const handle = createRequestHandler(router,admin,{database:db});
  expect((await handle(new Request("http://test/api/system/session-hooks",{method:"POST",headers:auth}))).status).toBe(409);
  expect(scopedDevice(db,legacy.token)?.id).toBe(legacy.device.id);
  expect(scopedDevice(db,sibling.token)?.id).toBe(sibling.device.id);
  expect(db.sqlite.query("select replaced_by from app_devices where id=?").get(legacy.device.id)).toEqual({replaced_by:""});
  expect(db.sqlite.query("select device_id from external_agent_sessions where id='codex:rollback-install'").get()).toEqual({device_id:legacy.device.id});
  expect(db.sqlite.query("select id from app_devices where revoked_at='' order by id").all()).toEqual([legacy.device.id,sibling.device.id].sort().map(id=>({id})));
  expect(db.sqlite.query("select id from app_devices where revoked_at<>''").all()).toHaveLength(1);
});
