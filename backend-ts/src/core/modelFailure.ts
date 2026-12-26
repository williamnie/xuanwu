interface ModelFailure {
  kind: "quota" | "login" | "network" | "other";
  text: string;
}

export const KEY_DENIED = "接口没接受这把密钥，请在“模型”里检查密钥和使用权限。";
export const KEY_ADDRESS = "请检查接口地址，确保它能用 OpenAI 兼容的聊天接口。";
export const KEY_REPLY = "接口用不了这个模型，请检查模型名和使用权限。";
export const CHATGPT_QUOTA = "ChatGPT 额度用完了，已暂停。额度恢复后，请在“模型”里点“继续使用”。";
export const CHATGPT_LOGIN = "请在“模型”里重新登录 ChatGPT。";
const login = (reason: string): ModelFailure => ({ kind: "login", text: `${reason}。请在运行玄武的那台电脑上重新登录 Codex。` });

/** Pi 的报错可能带请求内容。给主人只说原因和办法，原文里只取明确的等待分钟数。 */
export function modelFailure(why: string, retry = true): ModelFailure {
  const later = retry ? "我会稍后再试" : "请稍后再试";
  // 接口和 ChatGPT 的错误在进会话前就换成了安全提示。主循环再看到它时，仍要认得原来的原因。
  if (why === KEY_DENIED || why === KEY_ADDRESS || why === KEY_REPLY) return { kind: "other", text: why };
  if (why === CHATGPT_LOGIN) return { kind: "login", text: CHATGPT_LOGIN };
  if (why === CHATGPT_QUOTA) return { kind: "quota", text: CHATGPT_QUOTA };
  if (/ChatGPT usage limit|usage_limit_reached|insufficient_quota|quota exceeded|模型额度/i.test(why)) {
    const wait = /(?:try again in\s+~?|约 )(\d{1,6})\s*(?:min(?:ute)?s?\b|分钟)/i.exec(why);
    if (wait) {
      const minutes = Number(wait[1]);
      const when = minutes ? `约 ${minutes} 分钟后` : "不到 1 分钟就能";
      return { kind: "quota", text: `模型额度用完了，${when}恢复。${retry ? "我会自动再试。" : ""}` };
    }
    // Pi 也会把短时间请求太多的 429 写成同一句，没给时间就别断言订阅用完了。
    return { kind: "quota", text: `模型额度可能用完了，也可能是请求太多。${later}。` };
  }

  const status = /(?:^|OpenAI API error \(|\bHTTP\s+|\bstatus(?: code)?[:=]?\s+)([45]\d\d)\b/i.exec(why)?.[1];
  if (/\bcodex_login_expired\b|\btoken_expired\b|access token (?:has )?expired/i.test(why)) return login("登录已过期");
  if (/\bcodex_login_missing\b|No API key(?: found)? for (?:provider: )?openai-codex/i.test(why)) return login("还没登录");
  if (status === "401" || /\bcodex_login_(?:invalid_token|unsupported|account_mismatch|home_mismatch|refresh_failed)\b|\binvalid_auth_json\b/i.test(why)
    || /failed to extract accountId from token|authentication failed for "openai-codex"|\bunauthorized\b/i.test(why)) return login("登录信息用不了");

  if (status?.startsWith("5") || status === "429" || /模型服务暂时出了问题|bad gateway|service unavailable|internal server error|server_error|overloaded|too many requests|rate[ _-]?limit/i.test(why)) {
    return { kind: "network", text: `模型服务暂时出了问题，${later}。` };
  }
  if (/连不上模型服务|fetch failed|failed to fetch|unable to connect|network error|connection (?:error|refused|reset|was closed)|timed? ?out|socket hang up|WebSocket (?:closed|error|stream closed)/i.test(why)
    || /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/i.test(why)) {
    return { kind: "network", text: `连不上模型服务。请检查玄武那台电脑的网络，${later}。` };
  }
  return { kind: "other", text: "模型暂时连不上。" };
}
