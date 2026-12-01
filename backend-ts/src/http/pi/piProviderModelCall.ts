/**
 * "测试连接"真正调用一次选中的模型：列出模型只能证明 API 连得通，账号可能用不了目录里的某个模型
 * （例如 ChatGPT 账号登录的 Codex 列出 gpt-5.4 却不让调）。发一句很短的话，最多 16 个 token。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { createBrainModel } from "../../pi/brain/brainModel.ts";
import { cleanString } from "../../util/values.ts";
import { bt } from "../../i18n/text.ts";

export type ModelCallResult = { ok: true; latency_ms: number } | { ok: false; error: string; message: string };
/** OAuth（订阅登录）provider 的真实调用；测试可注入替身，生产走 Pi 运行时。 */
export type OAuthModelCall = (db: RunnerDatabase, providerId: string, modelId: string) => Promise<ModelCallResult>;

const CALL_TIMEOUT_MS = 30_000;
const PROMPT = "ping";

/** 测试请求里要试的模型：models 是逗号或换行分隔的列表，取第一个。 */
export function modelToCall(body: Record<string, unknown>): string {
  return cleanString(body.model) || cleanString(body.models).split(/[,\n]/).map((item) => item.trim()).find(Boolean) || "";
}

export async function callApiKeyModel(api: string, baseUrl: string, apiKey: string, modelId: string): Promise<ModelCallResult | null> {
  const base = new URL(baseUrl);
  base.pathname = base.pathname.replace(/\/+$/, "").replace(/\/models$/, "");
  const target = (path: string) => { const url = new URL(base); url.pathname = `${url.pathname}${path}`; return url; };
  let url: URL;
  let headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${apiKey}` };
  let body: Record<string, unknown>;
  if (api === "openai-completions") {
    url = target("/chat/completions");
    body = { model: modelId, messages: [{ role: "user", content: PROMPT }], max_tokens: 16 };
  } else if (api === "openai-responses") {
    url = target("/responses");
    body = { model: modelId, input: PROMPT, max_output_tokens: 16 };
  } else if (api === "anthropic") {
    url = target("/messages");
    headers = { "Content-Type": "application/json", Accept: "application/json", "anthropic-version": "2023-06-01", "x-api-key": apiKey };
    body = { model: modelId, max_tokens: 16, messages: [{ role: "user", content: PROMPT }] };
  } else {
    return null; // 其他原生协议暂不试调用，只报模型目录
  }
  const started = Date.now();
  try {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    if (response.ok) return { ok: true, latency_ms: Date.now() - started };
    const reason = await providerErrorText(response, apiKey);
    return { ok: false, error: "model_call_failed", message: `HTTP ${response.status}${reason ? bt("b.http.pi.piProviderModelCall.1", { reason }) : ""}` };
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { ok: false, error: timeout ? "model_call_timeout" : "model_call_failed", message: timeout ? bt("b.http.pi.piProviderModelCall.2") : bt("b.http.pi.piProviderModelCall.3") };
  }
}

async function providerErrorText(response: Response, apiKey: string): Promise<string> {
  const raw = await response.text().catch(() => "");
  let text = raw;
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } | string; message?: unknown };
    text = typeof parsed.error === "string" ? parsed.error : cleanString(parsed.error?.message) || cleanString(parsed.message) || raw;
  } catch { /* 不是 JSON：用原文 */ }
  return text.split(apiKey).join("***").replace(/\s+/g, " ").trim().slice(0, 160);
}

/** 生产实现：用 Pi 运行时按指定 provider / model 调一次（凭据按已保存的连接方式）。 */
export const callOAuthModelWithRuntime: OAuthModelCall = async (db, providerId, modelId) => {
  const started = Date.now();
  try {
    const model = createBrainModel(db, "connection_test", { pick: () => ({ model_provider: providerId, model_id: modelId }), timeoutMs: CALL_TIMEOUT_MS, maxTokens: 64 });
    await model({ systemPrompt: "只回复 ok。", userPrompt: PROMPT, schema: {}, schemaId: "connection.ping", attempt: 1, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    return { ok: true, latency_ms: Date.now() - started };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 回复被截断（推理模型把 token 用在思考上）说明调用本身是通的。
    if (/stopped: length/.test(message)) return { ok: true, latency_ms: Date.now() - started };
    return { ok: false, error: "model_call_failed", message: message.replace(/^triage model stopped: error \(?/, "").replace(/\)$/, "").slice(0, 200) };
  }
};
