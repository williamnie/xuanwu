import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";

export type PushResult = "OK" | "UNREGISTERED" | "INVALID_ARGUMENT" | "UNAVAILABLE" | "AUTH_ERROR" | "UNKNOWN";
/** Construct from identifiers only. Never pass a card, text, person or project to FCM. */
export function pushMessage(token: string, cardId: string, count: number, group: string) {
  return { message: { token,
    notification: { title: "玄武", body: `有 ${count} 件等你` },
    data: { card_id: cardId, count: String(count) },
    android: { priority: "high", collapse_key: group, notification: { channel_id: "decide", tag: group } }
  } };
}
export class FcmClient {
  private cached?: { token: string; expires: number; project: string };
  private refreshing?: Promise<{ token: string; expires: number; project: string }>;
  constructor(private readonly file: string, private readonly fetcher: typeof fetch = fetch, private readonly now = Date.now) {}
  private async credentials() {
    if (this.cached && this.cached.expires > this.now() + 60_000) return this.cached;
    if (!this.refreshing) this.refreshing = this.exchange().finally(() => { this.refreshing = undefined; });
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
  async send(token: string, cardId: string, count: number, group: string): Promise<PushResult> {
    let auth;
    try { auth = await this.credentials(); } catch { return "AUTH_ERROR"; }
    try {
      const response = await this.fetcher(`https://fcm.googleapis.com/v1/projects/${auth.project}/messages:send`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
        headers: { authorization: `Bearer ${auth.token}`, "content-type": "application/json" },
        body: JSON.stringify(pushMessage(token, cardId, count, group))
      });
      if (response.ok) return "OK";
      if (response.status === 401) { this.cached = undefined; return "AUTH_ERROR"; }
      const body = await response.json() as { error?: { details?: Array<{ "@type"?: string; errorCode?: string }> } };
      const code = body.error?.details?.find(d => d["@type"] === "type.googleapis.com/google.firebase.fcm.v1.FcmError")?.errorCode;
      if (code === "UNREGISTERED" || code === "INVALID_ARGUMENT") return code;
      return response.status >= 500 || response.status === 429 ? "UNAVAILABLE" : "UNKNOWN";
    } catch { return "UNKNOWN"; }
  }
}
