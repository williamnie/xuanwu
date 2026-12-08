import { createSign } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { agentSessionHeadline, agentSessionProject } from "./agentSessionSummary.ts";
import type { ExternalAgent } from "./sessionContinuationTypes.ts";
import { bt } from "../i18n/text.ts";

export type PushResult = "OK" | "UNREGISTERED" | "INVALID_ARGUMENT" | "UNAVAILABLE" | "AUTH_ERROR" | "UNKNOWN";
/** Explicit privacy exception: only the user's redacted session title, never an assistant reply. */
export type SessionPushNotice = { agent: ExternalAgent; project: string; headline: string; question: boolean };
export function pushMessage(token: string, cardId: string, count: number, group: string, body?: string, session?: SessionPushNotice) {
  const notice = cardId.startsWith("agent_session:") ? session : undefined;
  const project = notice ? agentSessionProject(notice.project) : "";
  const notification = notice ? {
    title: `${notice.agent}${project ? ` · ${project}` : ""}`,
    body: `${agentSessionHeadline(notice.headline, "", notice.agent, project)} — ${notice.question ? bt("b.app.fcm.1") : bt("b.app.fcm.2")}`
  } : { title: body?.trim() || (cardId.startsWith("brief:") ? bt("b.app.fcm.3") : cardId.startsWith("contact:") ? bt("b.app.fcm.4") : cardId.startsWith("todo:") ? bt("b.app.fcm.6") : bt("b.app.fcm.5", { count })) };
  return { message: { token,
    notification,
    data: { card_id: cardId, count: String(count) },
    android: { priority: "high", collapse_key: group, notification: { channel_id: "decide", tag: group } }
  } };
}
export type PushHealth = { status: "not_configured" | "pending" | "ready" | "auth_error" | "delivery_error"; last_failure_at: string | null; next_attempt_at: string | null };
export class FcmClient {
  readonly health: PushHealth = { status: "pending", last_failure_at: null, next_attempt_at: null };
  private fingerprint = "";
  private failures = 0;
  private retryAt = 0;
  recordFailure(status: "auth_error" | "delivery_error") {
    this.health.status = status;
    this.health.last_failure_at = new Date(this.now()).toISOString();
    if (status === "auth_error") {
      this.cached = undefined;
      this.retryAt = this.now() + Math.min(30 * 60_000, 30_000 * 2 ** Math.min(this.failures++, 6));
      this.health.next_attempt_at = new Date(this.retryAt).toISOString();
    }
  }
  private async refreshConfiguration() {
    const info = await stat(this.file).catch(() => null);
    const fingerprint = info ? `${info.mtimeMs}:${info.size}:${info.ino}` : "missing";
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint; this.cached = undefined; this.failures = 0; this.retryAt = 0;
      this.health.status = "pending"; this.health.next_attempt_at = null;
    }
  }
  private cached?: { token: string; expires: number; project: string };
  private refreshing?: Promise<{ token: string; expires: number; project: string }>;
  constructor(private readonly file: string, private readonly fetcher: typeof fetch = fetch, private readonly now = Date.now) {}
  private async credentials() {
    await this.refreshConfiguration();
    if (this.now() < this.retryAt) throw new Error("FCM authorization backoff");
    if (this.cached && this.cached.expires > this.now() + 60_000) return this.cached;
    if (!this.refreshing) this.refreshing = this.exchange().then(value => {
      this.retryAt = 0; this.health.status = "ready"; this.health.next_attempt_at = null; return value;
    }).catch(error => { this.recordFailure("auth_error"); throw error; }).finally(() => { this.refreshing = undefined; });
    return this.cached = await this.refreshing;
  }
  private async exchange() {
    const account = JSON.parse(await readFile(this.file, "utf8")) as { client_email: string; private_key: string; project_id: string };
    if (!account.client_email || !account.private_key || !/^[a-z][a-z0-9-]{4,62}$/.test(account.project_id)) throw new Error("invalid FCM configuration");
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const issued = Math.floor(this.now() / 1000);
    const claims = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: issued, exp: issued + 3600 })}`;
    const signature = createSign("RSA-SHA256").update(claims).sign(account.private_key, "base64url");
    const response = await this.fetcher("https://oauth2.googleapis.com/token", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${claims}.${signature}` }) });
    if (!response.ok) throw new Error("FCM authorization failed");
    const body = await response.json() as { access_token: string; expires_in: number };
    if (!body.access_token || !Number.isFinite(body.expires_in)) throw new Error("invalid FCM authorization");
    return { token: body.access_token, expires: this.now() + body.expires_in * 1000, project: account.project_id };
  }
  async send(token: string, cardId: string, count: number, group: string, line?: string, session?: SessionPushNotice): Promise<PushResult> {
    let auth;
    try { auth = await this.credentials(); } catch { return "AUTH_ERROR"; }
    try {
      const response = await this.fetcher(`https://fcm.googleapis.com/v1/projects/${auth.project}/messages:send`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
        body: JSON.stringify(pushMessage(token, cardId, count, group, line, session))
      });
      if (response.ok) { this.failures = 0; this.retryAt = 0; this.health.status = "ready"; this.health.next_attempt_at = null; return "OK"; }
      if (response.status === 401 || response.status === 403) { this.recordFailure("auth_error"); return "AUTH_ERROR"; }
      this.recordFailure("delivery_error");
      const body = await response.json() as { error?: { details?: Array<{ "@type"?: string; errorCode?: string }> } };
      const code = body.error?.details?.find(d => d["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError")?.errorCode;
      if (code === "UNREGISTERED" || code === "INVALID_ARGUMENT") return code;
      return response.status >= 500 || response.status === 429 ? "UNAVAILABLE" : "UNKNOWN";
    } catch { this.recordFailure("delivery_error"); return "UNKNOWN"; }
  }
}
