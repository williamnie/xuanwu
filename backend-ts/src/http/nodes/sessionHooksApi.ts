import { replaceSessionHookDevice } from "../../app/sessionHookDevices.ts";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { DEFAULT_ADDR } from "../../config/paths.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import { listRemoteNodes } from "../../db/repositories/nodes.ts";
import type { NodeHub } from "../../nodes/hub.ts";
import { executeSessionHooks, type HookExecutor, type HookInspection } from "../../nodes/sessionHooks.ts";
import { createDeviceToken, hashDeviceToken } from "../app/deviceTokens.ts";
import { requestBearerToken } from "../auth.ts";
import { HttpError, json } from "../errors.ts";
import { requireAutonomyUser } from "../pi/piAutonomyApi.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

const noStore = (data: unknown) => json(data, { headers: { "cache-control": "no-store" } });
const ownerPrefix = (target: string) => `session-hook:${target}:`;
export function revokeNodeHookTokens(db: RunnerDatabase, target: string, keepId = "") {
  const prefix = ownerPrefix(target);
  db.sqlite.run("update app_devices set revoked_at=? where scope='agent_report' and revoked_at='' and substr(id,1,?)=? and id<>?",
    [new Date().toISOString(), prefix.length, prefix, keepId]);
}

type Context = { database: RunnerDatabase; hub: NodeHub; addr?: string; local?: HookExecutor };

export function registerSessionHooksRoutes(router: Router, context: Context) {
  const { database: db, hub } = context;
  const installing = new Set<string>();
  // 使用服务实际绑定的地址；浏览器的 Host 和请求体均不能指定令牌发往哪里。
  const local: HookExecutor = context.local ?? (async (method, token) => {
    const url = new URL(`http://${context.addr ?? DEFAULT_ADDR}`);
    if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
    if (url.hostname === "[::]") url.hostname = "[::1]";
    return executeSessionHooks(url.origin, method, token);
  });
  const routes = (path: string, remote: boolean) => {
    const handle = async (request: Request, install: boolean) => {
      requireAutonomyUser(request);
      if (install && !requestBearerToken(request)) throw new HttpError(403, bt("b.http.nodes.sessionHooksApi.1"));
      const id = remote ? new URL(request.url).pathname.split("/")[3]! : "local";
      const node = remote ? listRemoteNodes(db).find(it => it.id === id) : undefined;
      if (remote && !node) throw new HttpError(404, bt("b.http.nodes.sessionHooksApi.2"));
      if (remote && !hub.isOnline(id)) throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.3"));
      if (install && installing.has(id)) throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.4"));
      if (install) installing.add(id);
      let issuedId = "";
      try {
        const run: HookExecutor = remote ? async (method, token) => {
          const result = await hub.request(id, method, token ? { token } : {}, 10_000);
          if (!validInspection(result)) throw new Error("invalid hook status");
          return result;
        } : local;
        const before = await run("hooks.status");
        const active = db.sqlite.query<{ id: string }, [string]>(
          "select id from app_devices where token_hash=? and scope='agent_report' and revoked_at=''"
        ).get(before.tokenHash);
        const owned = !!active?.id.startsWith(ownerPrefix(id));
        const installed = before.complete && owned;
        if (!install) return noStore({ installed, agents: before.agents, ...(!installed && before.tokenHash ? { repair: true } : {}) });

        let token: string | undefined;
        if (!owned) {
          issuedId = ownerPrefix(id) + randomUUID();
          token = createDeviceToken(db, bt("b.http.nodes.sessionHooksApi.5", { value: node?.name ?? hostname() }), "agent_report", issuedId).token;
        }
        const after = await run("hooks.install", token);
        if (!after.complete || after.tokenHash !== (token ? hashDeviceToken(token) : before.tokenHash)) {
          throw new Error("hook verification failed");
        }
        if (remote && !listRemoteNodes(db).some(it => it.id === id)) throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.6"));
        const keepId = issuedId || active!.id;
        db.transaction(() => {
          if (!db.sqlite.query("select 1 from app_devices where id=? and scope='agent_report' and revoked_at=''").get(keepId)) {
            throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.7"));
          }
          revokeNodeHookTokens(db, id, keepId);
          if (active && active.id !== keepId) replaceSessionHookDevice(db, active.id, keepId);
        }).immediate();
        return noStore({ installed: true, agents: after.agents });
      } catch (error) {
        if (issuedId) db.sqlite.run("update app_devices set revoked_at=? where id=? and revoked_at=''", [new Date().toISOString(), issuedId]);
        if (error instanceof HttpError) throw error;
        const reason = error instanceof Error ? error.message : "";
        if (remote && reason.includes("unknown method: hooks.")) {
          throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.8"));
        }
        if (reason.includes("等待上报到旧 hub")) throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.9"));
        if (reason.includes("需要安装 Node.js")) throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.10"));
        // 节点响应与文件解析错误均可能包含敏感信息，不回显原文。
        throw new HttpError(409, bt("b.http.nodes.sessionHooksApi.13", { value: install ? bt("b.http.nodes.sessionHooksApi.11") : bt("b.http.nodes.sessionHooksApi.12") }));
      } finally {
        if (install) installing.delete(id);
      }
    };
    router.get(path, request => handle(request, false));
    router.post(path, request => handle(request, true));
  };
  routes("/api/system/session-hooks", false);
  routes("/api/nodes/:id/session-hooks", true);
}

function validInspection(value: unknown): value is HookInspection {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<HookInspection>;
  return typeof v.complete === "boolean" && typeof v.tokenHash === "string" && /^(?:[a-f0-9]{64})?$/.test(v.tokenHash)
    && Array.isArray(v.agents) && v.agents.length > 0 && v.agents.length <= 2 && v.agents.every(a => a === "codex" || a === "claude");
}
