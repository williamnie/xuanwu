import { bt } from "../../i18n/text.ts";
/** 上手接口的业务错误：status 直接作为 HTTP 状态码返回。 */
export class OnboardingError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** 模型回的是一段文本：去掉代码块围栏，取第一个 { 到最后一个 } 解析。已经是对象时原样返回。 */
export function modelJson(raw: unknown): Record<string, unknown> {
  let value = raw;
  if (typeof raw === "string") {
    const body = raw.replace(/```(?:json)?/gi, "");
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    try { value = JSON.parse(start >= 0 && end > start ? body.slice(start, end + 1) : body); } catch { throw new Error(bt("b.pi.onboarding.onboardingErrors.1")); }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(bt("b.pi.onboarding.onboardingErrors.2"));
  return value as Record<string, unknown>;
}
