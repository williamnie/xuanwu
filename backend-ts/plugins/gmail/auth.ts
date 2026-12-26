/**
 * Gmail 授权。`bun auth.ts check`：本机有可用的登录令牌（含 refresh token 与账号地址）即通过，不联网——
 * 宿主做授权检查时只给最小环境（不含插件设置），过期的 access token 由 run / send 用 refresh token 刷新。
 * `bun auth.ts login`：OAuth（本机回环 + PKCE），在 127.0.0.1 随机端口接 Google 的回调，链接打印出来由页面展示。
 */
import { createHash, randomBytes } from "node:crypto";
import { api, endpoints, loadClient, SCOPES, storedToken, type Token, updateToken } from "./gmail.ts";

const mode = process.argv[2];

if (mode === "check") {
  const token = storedToken();
  if (token === null || token.email === "") {
    console.error("还没登录 Gmail：在插件中心点「授权」");
    process.exit(1);
  }
  console.log(process.env.XUANWU_GMAIL_CORE === "1" ? JSON.stringify({ account: token.email }) : `已授权：${token.email}`);
  process.exit(0);
}

if (mode !== "login") {
  console.error("用法：bun auth.ts check|login");
  process.exit(2);
}

const client = (() => {
  try {
    return loadClient();
  } catch (error) {
    // 登录输出会原样展示在页面上：给一句人话，不给堆栈。
    console.error(`${error instanceof Error ? error.message : String(error)}
玄武还没有通过 Google 审核的公共客户端，接 Gmail 暂时要用你自己的 OAuth 客户端：
1. 打开 https://console.cloud.google.com/ ，新建项目并启用 Gmail API；
2. 凭据 → 创建 OAuth 客户端 ID → 类型选「桌面应用」→ 下载 JSON；
3. 把文件放到 ~/.config/xuanwu-gmail/client.json（或在插件设置里填它的路径），再点一次授权。`);
    process.exit(1);
  }
})();
const urls = endpoints();
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const expected = randomBytes(16).toString("hex");
let finish: (code: string) => void = () => {};
let fail: (error: Error) => void = () => {};
const received = new Promise<string>((resolve, reject) => {
  finish = resolve;
  fail = reject;
});
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/") return new Response("not found", { status: 404 });
    if (url.searchParams.get("state") !== expected) return new Response("state 不对，请回到玄武重新点授权", { status: 400 });
    const error = url.searchParams.get("error");
    if (error !== null) {
      fail(new Error(`Google 拒绝了授权：${error}`));
      return new Response("授权没有完成，可以关掉这个页面", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    finish(url.searchParams.get("code") ?? "");
    return new Response("授权完成，可以关掉这个页面，回到玄武。", { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
});
const redirect = `http://127.0.0.1:${server.port}/`;
const authUrl = `${urls.auth}?${new URLSearchParams({
  client_id: client.clientId,
  redirect_uri: redirect,
  response_type: "code",
  scope: SCOPES.join(" "),
  access_type: "offline",
  prompt: "consent",
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: expected
})}`;
console.log("在这台电脑的浏览器里打开下面的链接，用你的 Google 账号授权（只要读邮件和发邮件两个权限）：\n");
console.log(authUrl);
console.log("\n授权后浏览器会跳回本机，这里会自动完成。");

const timer = setTimeout(() => fail(new Error("10 分钟内没有完成授权")), 10 * 60_000);
try {
  const code = await received;
  const response = await fetch(urls.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: client.clientId, client_secret: client.clientSecret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier })
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok || typeof body.access_token !== "string") throw new Error(`换令牌失败（${response.status}）：${String(body.error_description ?? body.error ?? "")}`);
  const token: Token = { access_token: body.access_token, refresh_token: "", expiry: Date.now() + Number(body.expires_in ?? 3600) * 1000, email: "" };
  const profile = await api<{ emailAddress: string }>("/users/me/profile", token);
  const email = profile.emailAddress.toLowerCase();
  updateToken(process.env, previous => {
    const refresh = typeof body.refresh_token === "string" ? body.refresh_token : previous?.email === email ? previous.refresh_token : undefined;
    if (!refresh) throw new Error("Google 没有给 refresh token：到 Google 账号的第三方访问里移除这个应用后重试");
    return { ...token, email, refresh_token: refresh };
  });
  console.log(`\n已授权：${profile.emailAddress}`);
  process.exit(0);
} catch (caught) {
  console.error(`\n${caught instanceof Error ? caught.message : String(caught)}`);
  process.exit(1);
} finally {
  clearTimeout(timer);
  server.stop(true);
}
