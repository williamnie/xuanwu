import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createCodexLoginService } from "../../pi/runtime/codexLoginCredentials.ts";
import type { Coder, Step } from "./code.ts";
import { MODEL_PORT, type ModelDoor } from "./gateway.ts";

/** 走 ChatGPT 登录，只读本机 Codex 的凭据，不刷新也不改它。 */
export function codexDoor(): ModelDoor {
  const home = process.env.CODEX_HOME || join(homedir(), ".codex");
  const key = {};
  const login = createCodexLoginService({ role: "worker", binding: () => ({ home, managedHome: home, key }) });
  return { async answer(path, request) {
    const found = await login.readOnlyCredentials.read("openai-codex").catch(() => undefined);
    if (found?.type !== "oauth") return Response.json({ error: { message: "ChatGPT 登录没有或者过期了，在这台电脑上打开一次 Codex 就好" } }, { status: 401 });
    const headers = new Headers(request.headers);
    for (const name of ["host", "connection", "content-length", "cookie", "x-api-key"]) headers.delete(name);
    headers.set("authorization", `Bearer ${found.access}`);
    headers.set("chatgpt-account-id", String(found.accountId));
    return await fetch(`https://chatgpt.com/backend-api/codex${path}${new URL(request.url).search}`, { method: request.method, headers, body: request.body, signal: request.signal, decompress: false, redirect: "manual" });
  } };
}

/** 本机的 Codex。没装就没有。 */
export function codexCoder(options: { model: string; effort: string }): Coder | undefined {
  const found = Bun.which("codex");
  if (!found) return undefined;
  const real = realpathSync(found);
  const at = real.indexOf("/lib/node_modules/");
  const prefix = at > 0 ? real.slice(0, at) : dirname(real);
  const settings = [`model_reasoning_effort=${JSON.stringify(options.effort)}`, 'model_provider="xuanwu"', `model_providers.xuanwu={name="xuanwu",base_url="http://127.0.0.1:${MODEL_PORT}/model",wire_api="responses",requires_openai_auth=false}`,
    // 它自己要联网的那些都关掉：插件市场、统计、检查更新、网页搜索。
    'web_search="disabled"', "analytics.enabled=false", "check_for_update_on_startup=false", "features.plugins=false", "features.apps=false"];
  return {
    name: "Codex", ro: [prefix], path: [at > 0 ? join(prefix, "bin") : prefix],
    // 外面已经关了一层，里面不用它自己再关、再问。
    argv: ({ task, thread }) => ["codex", "exec", ...(thread ? ["resume"] : []), "--json", "--ignore-user-config", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-m", options.model, ...settings.flatMap(item => ["-c", item]), "--", ...(thread ? [thread] : []), task],
    read: codexStep,
  };
}

/** Codex 吐出来的一行事件，挑出我们要的。 */
export function codexStep(line: string): Step {
  if (!line.startsWith("{")) return {};
  let event: Record<string, any>;
  try { event = JSON.parse(line); } catch { return {}; }
  const { item, usage } = event;
  if (event.type === "thread.started") return { thread: event.thread_id };
  if (event.type === "turn.failed" || event.type === "error") return { problem: String(event.error?.message ?? event.message ?? "Codex 出错了").slice(0, 500) };
  if (event.type === "turn.completed") return { problem: "", used: { input: (usage?.input_tokens ?? 0) - (usage?.cached_input_tokens ?? 0), cached: usage?.cached_input_tokens ?? 0, output: usage?.output_tokens ?? 0, calls: 1 } };
  if (item?.type === "agent_message" && event.type === "item.completed") return { said: item.text };
  if (item?.type !== "command_execution") return {};
  return event.type === "item.started" ? { command: item.command } : event.type === "item.completed" ? { ran: { command: item.command, code: item.exit_code } } : {};
}
