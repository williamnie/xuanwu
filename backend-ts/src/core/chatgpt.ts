import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AssistantMessageEvent, lazyStream, type OAuthAuth, type Provider } from "@earendil-works/pi-ai";
import { CredentialSynchronizationError, ModelRuntime, readStoredCredential } from "@earendil-works/pi-coding-agent";
import { diagnosePiOAuthFailure } from "../http/pi/piOAuthDiagnostics.ts";
import { MINUTE } from "./clock.ts";
import { brainOf } from "./model.ts";
import { CHATGPT_LOGIN, CHATGPT_QUOTA, forPi, modelFailure } from "./modelFailure.ts";
import { Refused } from "./turn.ts";

export interface ChatGPTView {
  status: "off" | "checking" | "ready" | "limited" | "pending" | "failed" | "relogin";
  message?: string;
  attempt?: string;
  manual?: boolean;
}

/** 考题只替换跟外面通信的部分，凭据仍交给 Pi。 */
export type ChatGPTMock = Pick<OAuthAuth, "login" | "refresh"> & Pick<Provider, "streamSimple">;
interface Attempt {
  id: string;
  controller: AbortController;
  url?: string;
  paste?: (value: string) => void;
  exchanging?: boolean;
  done: Promise<void>;
}

const provider = "openai";
const failed = "没能登录 ChatGPT，请重新试一次。";

/** Pi 收到回跳就会给浏览器显示成功。之后出错，只告诉网页失败在哪一步，不能带上原始响应。 */
function loginFailure(error: unknown, exchanging: boolean) {
  const why = error instanceof Error ? error.message : "";
  if (why.includes("Port 1455 is in use")) return "另一个登录还没结束，请先关掉它再试。";
  if (why === "OpenAI OAuth grant did not include chatgpt.tokens.use.direct") return "这次授权没有使用 ChatGPT 订阅的权限，请检查账号、工作空间和套餐。";
  if (why === "ChatGPT authorization failed: access_denied") return "未获授权。请确认所选工作空间和套餐允许玄武使用 ChatGPT 额度。";
  const { category, provider_code, http_status } = diagnosePiOAuthFailure(error, exchanging ? "token_exchange" : "provider_login");
  if (category === "credential_storage") return "没能保存 ChatGPT 登录凭据，请检查玄武数据目录的写入权限和剩余空间。";
  if (category === "invalid_token_response") return "OpenAI 返回的登录凭据不完整或无效，请重新登录。";
  if (category === "network") return "玄武连不上 OpenAI 登录服务，请检查这台电脑的网络后重试。";
  if (provider_code === "invalid_grant") return "浏览器已返回授权码，但 OpenAI 没有接受。请确认所选账号、工作空间和套餐允许玄武使用 ChatGPT 额度，再重新登录。";
  if (provider_code === "unsupported_country_region_territory") return "OpenAI 登录服务不支持当前网络所在的地区。";
  if (http_status) return `玄武向 OpenAI 获取登录凭据失败（HTTP ${http_status}），请稍后重新登录。`;
  return exchanging ? "已收到浏览器授权，但玄武没能取得登录凭据，请重新登录。" : failed;
}

/** 对方明确不认这份登录，或者存的登录本身坏了，才要重新登录。断网、超时、对方忙都不算，凭据还是好的。 */
function rejected(error: unknown): boolean {
  for (let one = error; one instanceof Error; one = one.cause) {
    if (/invalid_grant|token request failed \((?:400|401)\)|reconnect ChatGPT|grant did not include|auth derivation failed/i.test(one.message)) return true;
  }
  return false;
}

/** 独立于 Codex 和写代码的 Pi。只放在 veil 遮住的目录里，不能跟着软链接去改别人的登录。 */
function privateFiles(dir: string) {
  const home = join(dir, "chatgpt"), authPath = join(home, "auth.json"), device = join(home, "device-id");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!lstatSync(home).isDirectory()) throw new Error("ChatGPT 登录目录不对");
  chmodSync(home, 0o700);
  for (const path of [authPath, device]) {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) continue;
    if (!file.isFile() || file.nlink !== 1) throw new Error("ChatGPT 登录文件不对");
    chmodSync(path, 0o600);
  }
  function getDeviceId() {
    if (!existsSync(device)) writeFileSync(device, crypto.randomUUID(), { mode: 0o600, flag: "wx" });
    return readFileSync(device, "utf8").trim();
  }
  return { authPath, getDeviceId };
}

export async function openChatGPT(dir: string, mock?: ChatGPTMock) {
  const { authPath, getDeviceId } = privateFiles(dir);
  // Pi 的 openai 默认还认环境里的 OPENAI_API_KEY。只注册订阅，退出、额度用尽都不能换成按量付费。
  async function create() {
    const runtime = await ModelRuntime.create({ authPath, modelsPath: null, refreshOnCreate: false });
    const builtIn = runtime.getProvider(provider)!;
    const oauth = builtIn.auth.oauth!;
    runtime.registerNativeProvider({
      ...builtIn, auth: { oauth: mock ? { ...oauth, login: mock.login, refresh: mock.refresh } : oauth },
      streamSimple: mock?.streamSimple ?? builtIn.streamSimple,
    });
    return runtime;
  }
  const account = await create();
  let view: ChatGPTView = { status: readStoredCredential(provider, authPath)?.type === "oauth" ? "checking" : "off" };
  let changed = () => {};
  let pending: Attempt | undefined, leaving = false, closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  // 退出或重新登录前发出去的请求，迟到的错误不能让新登录失效。
  let generation = 0;
  function show(next: ChatGPTView) {
    view = next;
    if (!closed) changed();
  }
  const connected = () => view.status === "ready" || view.status === "limited";
  function expired(current: number) {
    if (current !== generation || leaving || closed || (view.status !== "checking" && !connected())) return;
    generation++;
    show({ status: "relogin", message: "ChatGPT 登录失效了，" + CHATGPT_LOGIN });
  }

  // 所有角色都由同一个运行时取凭据。Pi 在锁里检查剩余五分钟、续期、写回，再交给请求。
  async function auth(signal?: AbortSignal) {
    const current = generation;
    if (!closed && !leaving && (connected() || view.status === "checking")) {
      try {
        const result = await account.getAuth(provider, { signal });
        if (current === generation && result?.source === "OAuth" && result.auth.apiKey) return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (!rejected(error)) throw new Error(forPi(modelFailure("fetch failed", false).text, "fetch failed"));
      }
      expired(current);
    }
    throw new Error(CHATGPT_LOGIN);
  }
  async function check() {
    if (view.status !== "checking" && !connected()) return;
    try {
      await auth();
      if (view.status === "checking") show({ status: "ready" });
    } catch {
      // 登录失效 auth 已经告诉网页了。只是没连上的，下一分钟再续。不能把 Pi 的错误写进日志。
      if (view.status === "checking" && !view.message) show({ status: "checking", message: "连不上 ChatGPT，网好了会自动再试。" });
    }
  }

  /** 主脑和帮手各自记账。错误到达 Pi 的会话文件、流水和帮手结果前，只保留固定说法。 */
  async function make(modelId: string) {
    const runtime = await create();
    const model = runtime.getModel(provider, modelId);
    if (!model) throw new Error("ChatGPT 没有这个模型");
    runtime.getAuth = async (target, options) => {
      if ((typeof target === "string" ? target : target.provider) !== provider) return undefined;
      if (view.status === "limited") throw new Error(CHATGPT_QUOTA);
      return auth(options?.signal);
    };
    const stream = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (target, context, options) => {
      const current = generation;
      async function* clean(): AsyncGenerator<AssistantMessageEvent> {
        for await (const event of stream(target, context, { ...options, apiKey: undefined, maxRetries: 0 })) {
          if (event.type !== "error") { yield event; continue; }
          const { role, api, provider, model, usage, timestamp, stopReason, errorMessage = "" } = event.error;
          // Pi 把短时限流也写成 429。只在明确用完订阅额度时停下两边的请求，后台仍然续登录。
          const exhausted = /subscription_sharing_(?:workplace_individual_)?usage_limit_exceeded|insufficient_quota|usage_limit_reached|quota exceeded/i.test(errorMessage);
          if (exhausted && current === generation && view.status === "ready") show({ status: "limited" });
          const problem = modelFailure(exhausted ? CHATGPT_QUOTA : errorMessage, false);
          if (problem.kind === "login") expired(current);
          const why = problem.kind === "login" ? CHATGPT_LOGIN : /model_not_found|model is not supported|do not have access to (this |the )?model/i.test(errorMessage)
            ? "model_not_found" : exhausted ? problem.text : forPi(problem.text, errorMessage);
          yield { type: "error", reason: event.reason, error: { role, api, provider, model, usage, timestamp, stopReason, content: [], errorMessage: why } };
        }
      }
      return lazyStream(target, async () => clean(), undefined, options?.signal);
    };
    const brain = brainOf(runtime, model);
    brain.quotaPaused = () => view.status === "limited";
    return brain;
  }

  /** 授权网址只交给点击登录的页面。回跳网址只交给 Pi，由它核对 state、换令牌。 */
  async function login() {
    if (pending || leaving || closed || view.status === "checking" || connected()) throw new Refused("已经登录或正在登录。");
    generation++;
    const before = view, controller = new AbortController(), id = crypto.randomUUID();
    const attempt: Attempt = { id, controller, done: Promise.resolve() };
    pending = attempt;
    const update = () => show({ status: "pending", attempt: id, manual: !!attempt.paste,
      message: attempt.exchanging ? "已收到浏览器授权，玄武正在向 OpenAI 获取登录凭据。" : undefined });
    update();
    let opened!: () => void;
    const link = new Promise<void>(yes => { opened = yes; });
    const timeout = setTimeout(() => controller.abort("timeout"), 10 * MINUTE);
    const { signal } = controller;
    attempt.done = account.login(provider, "oauth", {
      signal,
      notify(event) {
        if (signal.aborted || pending !== attempt) return;
        if (event.type === "progress" && event.message === "Exchanging authorization code for tokens...") {
          attempt.exchanging = true;
          attempt.paste = undefined;
          update();
          return;
        }
        if (event.type !== "auth_url") return;
        const address = URL.parse(event.url);
        if (address?.origin !== "https://auth.openai.com" || address.pathname !== "/api/accounts/authorize"
          || address.username || address.password || address.hash || !address.searchParams.get("state")
          || [...address.searchParams.keys()].some(key => /token|secret|^code$/i.test(key))) {
          controller.abort("invalid");
          return;
        }
        attempt.url = address.href;
        opened();
      },
      async prompt(prompt) {
        if (prompt.type !== "manual_code" || pending !== attempt) throw new Error(failed);
        const stop = prompt.signal ? AbortSignal.any([signal, prompt.signal]) : signal;
        stop.throwIfAborted();
        try {
          return await new Promise<string>((yes, no) => {
            stop.addEventListener("abort", () => no(new Error("已取消登录")), { once: true });
            attempt.paste = yes;
            update();
          });
        } finally {
          attempt.paste = undefined;
          if (pending === attempt && !signal.aborted) update();
        }
      },
    }, { getDeviceId, agentName: "Xuanwu" }).then(() => {
      show({ status: "ready" });
    }, async error => {
      // 取消可能恰好赶在 Pi 已写盘、还在更新模型列表的那一刻。
      if (error instanceof CredentialSynchronizationError) {
        if (!signal.aborted) { show({ status: "ready" }); return; }
        try { await logout(); } catch { show({ status: "relogin", message: "登录已写入，请再点一次退出。" }); }
        return;
      }
      if (signal.reason === "cancel") show(before);
      else {
        const message = signal.reason === "timeout" ? "等了太久，登录已取消，请重试。"
          : loginFailure(error, !!attempt.exchanging);
        show({ status: before.status === "relogin" ? "relogin" : "failed", message });
      }
    }).finally(() => {
      clearTimeout(timeout);
      pending = undefined;
      controller.abort();
      opened();
    });
    await link;
    if (!attempt.url) throw new Refused(view.message ?? failed);
    return { url: attempt.url };
  }

  async function logout() {
    leaving = true;
    generation++;
    try {
      await account.logout(provider);
    } catch (error) {
      if (!(error instanceof CredentialSynchronizationError)) throw new Refused("没能退出 ChatGPT，请重试。");
    } finally { leaving = false; }
    show({ status: "off" });
  }

  async function act(body: Record<string, unknown>) {
    if (body.act === "login") return login();
    if (body.act === "resume" && view.status === "limited" && !leaving) {
      show({ status: "ready" });
      return;
    }
    if (body.act === "logout") {
      if (pending || leaving) throw new Refused("先结束正在进行的登录。");
      return logout();
    }
    const attempt = pending;
    if (!attempt || attempt.id !== body.attempt) throw new Refused("这次登录已经结束了。");
    if (body.act === "cancel") {
      attempt.controller.abort("cancel");
      await attempt.done;
      return;
    }
    if (attempt.exchanging) throw new Refused("已收到浏览器授权，请等玄武完成登录。");
    if (body.act === "open" && attempt.url) return { url: attempt.url };
    if (body.act !== "paste" || !attempt.paste) throw new Refused("现在不用贴网址。");
    const address = typeof body.url === "string" && body.url.length <= 8192 ? URL.parse(body.url.trim()) : null;
    if (!attempt.url || address?.origin !== "http://127.0.0.1:1455" || address.pathname !== "/auth/callback" || !address.searchParams.get("code")
      || address.searchParams.get("state") !== new URL(attempt.url).searchParams.get("state")) throw new Refused("请贴上这次登录后地址栏里的完整网址。");
    attempt.paste(address.href);
    attempt.paste = undefined;
  }

  return {
    view: () => view, act, make,
    models: account.getModels(provider).map(model => model.id),
    start(push: () => void) {
      changed = push;
      // 没人说话也要续，按真实时间，跟网页上的模拟钟无关。
      void check();
      timer = setInterval(() => void check(), MINUTE);
    },
    async close() {
      closed = true;
      clearInterval(timer);
      pending?.controller.abort("cancel");
      await pending?.done;
      await account.settleCredentialWrites();
    },
  };
}
