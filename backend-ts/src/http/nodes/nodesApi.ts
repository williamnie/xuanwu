import { registerSessionHooksRoutes, revokeNodeHookTokens } from "./sessionHooksApi.ts";
import type { RunnerDatabase } from "../../db/database.ts";
import {
  createRemoteNode,
  findRemoteNodeByToken,
  listRemoteNodes,
  normalizeNodeInfo,
  recordRemoteNodeHello,
  renameRemoteNode,
  revokeRemoteNode,
  rotateRemoteNodeToken,
  touchRemoteNode,
  type RemoteNode
} from "../../db/repositories/nodes.ts";
import { NodeOfflineError, type NodeHub } from "../../nodes/hub.ts";
import { NODE_PROXY_READ_METHODS } from "../../nodes/coreNodeReadProxy.ts";
import { isPrivateNetworkAddress } from "../../nodes/network.ts";
import { readNodeNativeTerminals } from "../../nodes/nativeTerminals.ts";
import {
  NODE_HEARTBEAT_MS,
  NODE_HELLO_PATH,
  NODE_MESSAGES_MAX_BATCH,
  NODE_MESSAGES_PATH,
  NODE_PROTOCOL_VERSION,
  NODE_STREAM_PATH,
  type NodeHelloResponse,
  type NodeUpstreamMessage
} from "../../nodes/protocol.ts";
import { bunBuildInfo } from "../../buildInfo.ts";
import { requestBearerToken } from "../auth.ts";
import { createBoundedEventStream } from "../boundedEventStream.ts";
import { HttpError, isSqliteContention, json, jsonError, parseJsonBody } from "../errors.ts";
import { requestPeerAddress } from "../peerAddress.ts";
import type { Router } from "../router.ts";
import { requireUserRequest } from "../userRequest.ts";
import { cleanString, isRecord } from "../../util/values.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { bt } from "../../i18n/text.ts";

type NodesApiContext = {
  database: RunnerDatabase;
  heartbeatMs?: number;
  addr?: string;
  hub: NodeHub;
};

export function registerNodesRoutes(router: Router, context: NodesApiContext): void {
  registerSessionHooksRoutes(router, context);
  // 管理接口：走全局 Bearer 鉴权。
  router.get("/api/nodes", () => json({ nodes: listRemoteNodes(context.database).map((node) => nodeView(context, node)) }));
  router.post("/api/nodes", async (request) => {
    const body = await parseObjectBody(request);
    const created = createRemoteNode(context.database, { name: body.name });
    return json({ node: nodeView(context, created.node), token: created.token }, { status: 201 });
  });
  router.patch("/api/nodes/:id", async (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const body = await parseObjectBody(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 64) return jsonError(400, bt("b.http.nodes.nodesApi.1"));
    const node = renameRemoteNode(context.database, id, name);
    if (!node) return jsonError(404, "node not found");
    return json({ node: nodeView(context, node) });
  });
  router.post("/api/nodes/:id/rotate-token", (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const rotated = rotateRemoteNodeToken(context.database, id);
    if (!rotated) return jsonError(404, "node not found");
    context.hub.disconnect(id);
    return json({ node: nodeView(context, rotated.node), token: rotated.token }, { headers: { "Cache-Control": "no-store" } });
  });
  // 节点上 herdr 等原生终端的实时清单：hello 只在连接时上报，pane 变化需现查。
  router.get("/api/nodes/:id/native-terminals", async (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const node = listRemoteNodes(context.database).find((item) => item.id === id && !item.revoked_at);
    if (!node) return jsonError(404, "node not found");
    const view = await readNodeNativeTerminals(context.hub, node);
    return json({ ...view, errors: view.errors.map((item) => ({ ...item, error: redactSensitiveText(item.error) })) });
  });
  // Agentic Worker 与 Core 分进程部署时没有节点连接；其 PI 验收的只读仓库 / git 读取经此转发到节点。
  router.post("/api/nodes/:id/read", async (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const node = listRemoteNodes(context.database).find((item) => item.id === id && !item.revoked_at);
    if (!node) return jsonError(404, "node not found");
    const body = await parseObjectBody(request);
    const method = cleanString(body.method);
    if (!(NODE_PROXY_READ_METHODS as readonly string[]).includes(method)) return jsonError(400, `node read method ${method} is not allowed`);
    if (!context.hub.isOnline(id)) return json({ offline: true }, { status: 503 });
    const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 15_000, 1_000), 60_000);
    try {
      return json({ result: await context.hub.request(id, method, body.params ?? {}, timeoutMs) });
    } catch (error) {
      if (error instanceof NodeOfflineError) return json({ offline: true }, { status: 503 });
      return json({ error: redactSensitiveText(error instanceof Error ? error.message : String(error)).slice(0, 2_000) }, { status: 502 });
    }
  });
  // 切换节点上的 Claude 运行方式：节点空闲时写入节点设置并重建实例，随后重新握手更新能力。
  router.put("/api/nodes/:id/providers/claude/mode", async (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const node = listRemoteNodes(context.database).find((item) => item.id === id && !item.revoked_at);
    if (!node) return jsonError(404, "node not found");
    if (!context.hub.isOnline(id)) return jsonError(409, bt("b.http.nodes.nodesApi.2"));
    const body = await parseObjectBody(request);
    try {
      const result = await context.hub.request(id, "provider.claude_mode", { mode: body.mode }, 60_000);
      const updated = listRemoteNodes(context.database).find((item) => item.id === id);
      return json({ result, node: updated ? nodeView(context, updated) : null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("unknown method")) return jsonError(409, bt("b.http.nodes.nodesApi.3"));
      return jsonError(409, redactSensitiveText(message).slice(0, 300));
    }
  });
  // 节点上的 herdr 一键安装与进度；安装在节点本机后台运行。
  const herdrInstall = async (request: Request, method: string) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const node = listRemoteNodes(context.database).find((item) => item.id === id && !item.revoked_at);
    if (!node) return jsonError(404, "node not found");
    if (!context.hub.isOnline(id)) return jsonError(409, bt("b.http.nodes.nodesApi.4"));
    try {
      return json(await context.hub.request(id, method, {}, 15_000));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("unknown method")) return jsonError(409, bt("b.http.nodes.nodesApi.5"));
      return jsonError(409, redactSensitiveText(message).slice(0, 300));
    }
  };
  router.get("/api/nodes/:id/providers/claude/herdr-install", (request) => herdrInstall(request, "provider.herdr_install_status"));
  router.post("/api/nodes/:id/providers/claude/herdr-install", (request) => {
    requireUserRequest(request);
    return herdrInstall(request, "provider.herdr_install");
  });
  router.delete("/api/nodes/:id", (request) => {
    const id = decodeURIComponent(new URL(request.url).pathname.split("/")[3] ?? "");
    const revoked = context.database.transaction(() => {
      if (!revokeRemoteNode(context.database, id)) return false;
      revokeNodeHookTokens(context.database, id);
      return true;
    }).immediate();
    if (!revoked) return jsonError(404, "node not found");
    context.hub.disconnect(id);
    return json({ ok: true });
  });

  // 节点通道：用节点自己的密钥鉴权（已从全局鉴权中豁免）。
  router.post(NODE_HELLO_PATH, async (request) => {
    authenticateNode(context, request);
    const body = await parseObjectBody(request);
    // 读取请求体可能等待网络，期间密钥可能已轮换，写入前重新鉴权。
    const node = authenticateNode(context, request);
    if (body.protocol !== NODE_PROTOCOL_VERSION) {
      return jsonError(409, `unsupported node protocol ${String(body.protocol)}; hub speaks ${NODE_PROTOCOL_VERSION}`);
    }
    const remoteAddr = requestPeerAddress(request);
    const saved = recordRemoteNodeHello(context.database, node.id, { info: normalizeNodeInfo(body), remoteAddr });
    const activeRuns = Array.isArray(body.active_runs)
      ? body.active_runs.filter((run): run is string => typeof run === "string").slice(0, 1_000)
      : [];
    context.hub.reportHello(saved.id, activeRuns);
    const response: NodeHelloResponse = {
      name: saved.name,
      node_id: saved.id,
      private_network: isPrivateNetworkAddress(remoteAddr),
      protocol: NODE_PROTOCOL_VERSION
    };
    return json(response);
  });
  router.get(NODE_STREAM_PATH, (request) => nodeStreamResponse(context, authenticateNode(context, request), request.signal));
  router.post(NODE_MESSAGES_PATH, async (request) => {
    authenticateNode(context, request);
    const messages = parseUpstreamMessages(await parseJsonBody(request));
    const node = authenticateNode(context, request);
    return json({ acks: context.hub.receive(node.id, messages) });
  });
}

function nodeStreamResponse(context: NodesApiContext, node: RemoteNode, signal: AbortSignal): Response {
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let detach: (() => void) | undefined;
  let persistenceDeferred = false;
  const touch = () => {
    try {
      touchRemoteNode(context.database, node.id);
      persistenceDeferred = false;
    } catch (error) {
      if (!isSqliteContention(error)) throw error;
      // 在线状态由连接表维护；时间戳遇锁可留到下一次心跳，不能拖垮 Core。
      if (!persistenceDeferred) {
        console.warn(JSON.stringify({ event: "node.heartbeat_deferred", node_id: node.id, reason: "sqlite_contention" }));
      }
      persistenceDeferred = true;
    }
  };
  const output = createBoundedEventStream({
    signal,
    onClose() {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      detach?.();
    }
  });
  if (output.write(`retry: 1000\n\n: connected\n\n`)) {
    try {
      // 首次写入的非临时错误仍交给路由处理，失败时尚未发布节点在线状态。
      touch();
      detach = context.hub.attach(node.id, { close: () => output.close(), write: (frame) => output.write(frame) });
    } catch (error) {
      output.abort();
      throw error;
    }
    heartbeat = setInterval(() => {
      try {
        if (output.write(": heartbeat\n\n")) touch();
      } catch (error) {
        // 定时器已脱离 HTTP 路由的异常边界；异常只关闭本连接，让节点重连。
        output.abort();
        console.error(JSON.stringify({
          event: "node.heartbeat_failed",
          node_id: node.id,
          error_name: error instanceof Error ? error.name : "Error",
          error: redactSensitiveText(error instanceof Error ? error.message : String(error))
        }));
      }
    }, context.heartbeatMs ?? NODE_HEARTBEAT_MS);
  }
  return new Response(output.stream, {
    headers: {
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "Content-Type": "text/event-stream",
      "X-Accel-Buffering": "no"
    }
  });
}

function authenticateNode(context: NodesApiContext, request: Request): RemoteNode {
  const node = findRemoteNodeByToken(context.database, requestBearerToken(request));
  if (!node) throw new HttpError(401, "unauthorized");
  return node;
}

function nodeView(context: NodesApiContext, node: RemoteNode) {
  const hubVersion = bunBuildInfo().version;
  return {
    ...node,
    hub_version: hubVersion,
    online: context.hub.isOnline(node.id),
    // 节点与中心版本不同可能缺少新的协议能力，提示升级节点。
    version_mismatch: node.info.version !== "" && node.info.version !== hubVersion,
    private_network: node.last_remote_addr === "" ? null : isPrivateNetworkAddress(node.last_remote_addr)
  };
}

export function parseUpstreamMessages(value: unknown): NodeUpstreamMessage[] {
  const messages = isRecord(value) && Array.isArray(value.messages) ? value.messages : null;
  if (!messages) throw new HttpError(400, "messages must be an array");
  if (messages.length > NODE_MESSAGES_MAX_BATCH) throw new HttpError(413, `at most ${NODE_MESSAGES_MAX_BATCH} messages per batch`);
  return messages.map((message): NodeUpstreamMessage => {
    if (!isRecord(message)) throw new HttpError(400, "invalid message");
    if (message.type === "res" && cleanString(message.id) !== "") {
      return message.ok === true
        ? { type: "res", id: cleanString(message.id), ok: true, result: message.result }
        : { type: "res", id: cleanString(message.id), ok: false, error: cleanString(message.error) || "node request failed" };
    }
    if (message.type === "event" && cleanString(message.runRef) !== "" && Number.isSafeInteger(message.seq) && Number(message.seq) > 0) {
      return { type: "event", runRef: cleanString(message.runRef), seq: Number(message.seq), event: message.event };
    }
    throw new HttpError(400, "invalid message");
  });
}

async function parseObjectBody(request: Request): Promise<Record<string, unknown>> {
  const body = await parseJsonBody(request);
  if (!isRecord(body)) throw new HttpError(400, "body must be an object");
  return body;
}
