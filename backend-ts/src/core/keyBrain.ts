import { type AssistantMessageEvent, lazyStream } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { brainOf } from "./model.ts";
import { forPi, KEY_ADDRESS, KEY_DENIED, KEY_QUOTA, KEY_REPLY, modelFailure } from "./modelFailure.ts";

export interface KeyAccount {
  provider: string;
  name: string;
  model: string;
  apiKey: string;
  baseUrl?: string;
}
export type KeyFetch = (request: Request) => Promise<Response>;

/** 只传固定提示。错误正文、响应头和没答完的话里都可能有服务原样退回的密钥。 */
function failure(status: number, why: string, custom: boolean) {
  // Gemini 每分钟限流也说 exceeded your current quota，但会写多久后再试，那种不算余额用完。
  if (status === 402 || (/insufficient[ _](?:quota|credits?|balance)|exceeded your current quota|credit balance is too low/i.test(why) && !/retry in/i.test(why))) return KEY_QUOTA;
  if (status === 401 || status === 403 || /invalid[ _-]api[ _-]key|api key not valid|incorrect api key|unauthorized/i.test(why)) return KEY_DENIED;
  if (/model_not_found/i.test(why)) return KEY_REPLY;
  const text = custom && (status < 400 || status === 404 || status === 405) ? KEY_ADDRESS
    : status === 400 || status === 404 ? KEY_REPLY : modelFailure(status ? String(status) : "fetch failed", false).text;
  return forPi(text, status ? `${status} ${why}` : why);
}

/** 跟 ChatGPT 分开建运行时。密钥只按字面用，不交给 Pi 当环境变量名或 !命令解析。 */
export async function keyBrain(account: KeyAccount, id: string, send: KeyFetch = request => fetch(request)) {
  const runtime = await ModelRuntime.create({ modelsPath: null, authPath: "/dev/null", refreshOnCreate: false });
  const { baseUrl, provider } = account;
  if (baseUrl) {
    runtime.registerProvider(provider, {
      name: account.name, api: "openai-completions", baseUrl,
      models: [{
        id: account.model, name: account.model, input: ["text"], reasoning: false, contextWindow: 128_000, maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: "max_tokens" },
      }],
    });
  }
  const model = runtime.getModel(provider, id);
  if (!model) throw new Error(KEY_REPLY);
  // 子会话开工前会另查一次凭据。登记占位符，避免 Pi 去锁 /dev/null；发送时仍只从 account 取当下的密钥。
  await runtime.setRuntimeApiKey(provider, "unused");
  const origin = new URL(model.baseUrl).origin;
  // 无密钥的本地服务也要过 SDK 的非空检查，发出去前去掉整个鉴权头。
  runtime.getAuth = async target => (typeof target === "string" ? target : target.provider) === provider
    ? { auth: { apiKey: account.apiKey || "unused" } } : undefined;
  const stream = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (target, context, options) => {
    let status = 0;
    const key = account.apiKey;
    const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, { ...init, redirect: "error" });
      if (new URL(request.url).origin !== origin) throw new Error(KEY_ADDRESS);
      if (!key) request.headers.delete("authorization");
      const reply = await send(request);
      status = reply.status;
      if (baseUrl && reply.ok && reply.headers.get("content-type")?.includes("text/html")) {
        await reply.body?.cancel();
        throw new Error(KEY_ADDRESS);
      }
      return reply;
    };
    async function* clean(): AsyncGenerator<AssistantMessageEvent> {
      try {
        for await (const event of stream(target, context, { ...options, apiKey: key || "unused", fetch: transport as typeof fetch, maxRetries: 0 })) {
          if (event.type === "error") {
            const { role, api, provider, model, usage, timestamp, stopReason, errorMessage = "" } = event.error;
            yield { type: "error", reason: event.reason, error: { role, api, provider, model, usage, timestamp, stopReason, content: [],
              errorMessage: failure(status, errorMessage, !!baseUrl) } };
          } else {
            // 有些兼容服务会把请求原样放在成功回复里。不能带进会话或工具参数。
            if (key && event.type === "done" && JSON.stringify(event.message.content).includes(key)) throw new Error();
            if (key && event.type === "toolcall_end" && JSON.stringify(event.toolCall).includes(key)) throw new Error();
            yield event;
          }
        }
      } catch { throw new Error(failure(status, "", !!baseUrl)); }
    }
    return lazyStream(target, async () => clean(), undefined, options?.signal);
  };
  return brainOf(runtime, model);
}
