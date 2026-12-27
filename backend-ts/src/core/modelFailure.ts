import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai";

interface ModelFailure {
  kind: "quota" | "login" | "network" | "other";
  text: string;
}

export const KEY_DENIED = "接口没接受这把密钥，请在“模型”里检查密钥和使用权限。";
export const KEY_ADDRESS = "请检查接口地址，确保它能用 OpenAI 兼容的聊天接口。";
export const KEY_REPLY = "接口用不了这个模型，请检查模型名和使用权限。";
export const KEY_QUOTA = "这把密钥的余额或额度用完了，请到服务商那里充值，或在“模型”里换一个。";
const TOO_LONG = "这段对话太长，这个模型装不下，请在“模型”里换一个能装更多内容的。";
export const CHATGPT_QUOTA = "ChatGPT 额度用完了，已暂停。额度恢复后，请在“模型”里点“继续使用”。";
export const CHATGPT_LOGIN = "请在“模型”里重新登录 ChatGPT。";
const login = (reason: string): ModelFailure => ({ kind: "login", text: `${reason}。请在运行玄武的那台电脑上重新登录 Codex。` });

const RETRY = "（fetch failed）", LONG = "（context_length_exceeded）";
/** Pi 只看报错里的英文来决定重试还是压缩对话。原文不能往下传，就在安全的说法后面留一个固定记号。 */
export function forPi(text: string, raw: string): string {
  const seen = { role: "assistant", stopReason: "error", errorMessage: raw } as Parameters<typeof isRetryableAssistantError>[0];
  if (isContextOverflow(seen)) return TOO_LONG + LONG;
  return isRetryableAssistantError(seen) ? text + RETRY : text;
}
/** 给人看的时候去掉记号。 */
export const withoutMark = (text: string) => text.endsWith(RETRY) ? text.slice(0, -RETRY.length) : text.endsWith(LONG) ? text.slice(0, -LONG.length) : text;

/** Pi 的报错可能带请求内容。给主人只说原因和办法，原文里只取明确的等待分钟数。 */
export function modelFailure(raw: string, retry = true, language: "zh" | "en" = "zh"): ModelFailure {
  const failure = classify(raw, retry);
  return language === "en" ? { ...failure, text: modelNotice(failure.text, retry) } : failure;
}
function classify(raw: string, retry: boolean): ModelFailure {
  const why = withoutMark(raw);
  const later = retry ? "我会稍后再试" : "请稍后再试";
  // 接口和 ChatGPT 的错误在进会话前就换成了安全提示。主循环再看到它时，仍要认得原来的原因。
  if (/model_not_found|model has been (?:disabled|deprecated)|model is not supported/i.test(why)) return { kind: "other", text: KEY_REPLY };
  if (why === KEY_DENIED || why === KEY_ADDRESS || why === KEY_REPLY || why === TOO_LONG) return { kind: "other", text: why };
  if (why === KEY_QUOTA) return { kind: "quota", text: why };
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

const notices = new Map([
  [KEY_DENIED, "The API rejected this key. Check the key and permissions in Models."],
  [KEY_ADDRESS, "Check that the API address supports OpenAI-compatible chat."],
  [KEY_REPLY, "This model isn’t available. Check its name and access permissions."],
  [KEY_QUOTA, "This API key is out of credit or quota. Top up with your provider or switch keys in Models."],
  [TOO_LONG, "This conversation is too long. Choose a model with a larger context window in Models."],
  [CHATGPT_LOGIN, "Sign in to ChatGPT again in Models."],
  [CHATGPT_QUOTA, "ChatGPT quota exhausted. ChatGPT is paused. Select Resume in Models when your quota resets."],
  ["模型暂时连不上。", "The model is temporarily unavailable."],
  ["登录已过期", "Your sign-in expired."], ["还没登录", "You’re not signed in."], ["登录信息用不了", "Your sign-in is invalid."],
]);

/** 只翻已经归类的安全提示，不把供应商原文带给主人。 */
export function modelNotice(text: string, retry = true): string {
  const known = notices.get(text);
  if (known) return known;
  const later = retry ? "I’ll retry shortly." : "Please try again later.";
  const login = text.split("。请在运行玄武的那台电脑上重新登录 Codex。");
  if (login.length === 2) return `${notices.get(login[0]) ?? ""} Sign in to Codex again on the computer running Xuanwu.`;
  if (text.startsWith("模型额度用完了")) {
    const minutes = text.match(/约 (\d+) 分钟/)?.[1];
    return `Model quota exhausted. It resets in ${minutes ? `about ${minutes} minutes` : "less than a minute"}.${retry ? " I’ll retry automatically." : ""}`;
  }
  if (text.startsWith("模型额度可能用完了")) return `The model may be out of quota or rate limited. ${later}`;
  if (text.startsWith("模型服务暂时出了问题")) return `The model service is temporarily unavailable. ${later}`;
  if (text.startsWith("连不上模型服务")) return `Can’t reach the model. Check the network on the computer running Xuanwu. ${later}`;
  return text;
}
