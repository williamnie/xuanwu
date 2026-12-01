// 从本机 Pi 导入凭据（TD-8 A3）：只读 `~/.pi/agent/auth.json`，逐个 provider 复制到玄武自己的 auth.json，已有的不覆盖。
// 只在本机访问时可用（请求方是 loopback），远程访问返回 403。审计只记 provider 名单，不记凭据内容。
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createPiActionEvent } from "../../db/repositories/pi.ts";
import { HttpError, json } from "../errors.ts";
import { requestPeerAddress } from "../peerAddress.ts";
import type { Router } from "../router.ts";
import { insertPiCredentialsIfAbsent } from "./piCredentialFile.ts";
import { type PiOAuthContext, piAuthPath } from "./piOAuthApi.ts";
import { bt } from "../../i18n/text.ts";

export type LocalPiImportResult = {
  imported: string[];
  skipped: string[];
  /** 源文件里格式不对、无法识别的条目（只给 provider 名）。 */
  invalid: string[];
};

export function registerPiLocalImportRoutes(router: Router, context: PiOAuthContext): void {
  router.post("/api/pi/credentials/import-local-pi", async (request) => {
    if (!isLocalRequest(request)) throw new HttpError(403, bt("b.http.pi.piLocalPiImportApi.1"));
    return json(await importLocalPiCredentials(context));
  });
}

export function isLocalRequest(request: Request): boolean {
  const address = requestPeerAddress(request);
  return address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");
}

export function localPiAgentDir(context: Pick<PiOAuthContext, "localPiAgentDir">): string {
  return context.localPiAgentDir ?? join(homedir(), ".pi", "agent");
}

export async function importLocalPiCredentials(context: PiOAuthContext): Promise<LocalPiImportResult> {
  const sourcePath = join(localPiAgentDir(context), "auth.json");
  const source = await readSource(sourcePath);
  const entries: Array<readonly [string, Record<string, unknown>]> = [];
  const invalid: string[] = [];
  for (const [provider, credential] of Object.entries(source)) {
    if (isCredential(credential)) entries.push([provider, credential]);
    else invalid.push(provider);
  }
  const { imported, skipped } = await insertPiCredentialsIfAbsent(piAuthPath(context.database), entries);
  const result = { imported, skipped, invalid };
  createPiActionEvent(context.database, {
    action_id: `provider-credentials:import-local-pi:${crypto.randomUUID()}`,
    actor: "user",
    error: "",
    event_type: "provider_credentials_imported",
    payload_json: JSON.stringify({ source: "local_pi" }),
    reason: "import credentials from local Pi",
    result_json: JSON.stringify(result)
  });
  return result;
}

async function readSource(path: string): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") throw new HttpError(404, bt("b.http.pi.piLocalPiImportApi.2", { path }));
    throw new HttpError(500, bt("b.http.pi.piLocalPiImportApi.3", { path }));
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(422, bt("b.http.pi.piLocalPiImportApi.4", { path }));
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(422, bt("b.http.pi.piLocalPiImportApi.5", { path }));
  return value as Record<string, unknown>;
}

function isCredential(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const type = (value as { type?: unknown }).type;
  return type === "api_key" || type === "oauth";
}
