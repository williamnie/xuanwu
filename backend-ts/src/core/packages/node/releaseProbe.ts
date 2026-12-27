import type { ReleaseObservation, ReleaseProfile } from "../delivery/effectTypes.ts";

interface Resource { url: URL; environment: string }
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const LABEL = /^[a-zA-Z0-9][\w.:/-]{0,119}$/;
const STATES = ["pending", "running", "succeeded", "failed", "unknown"] as const;
const unknown = (): ReleaseObservation => ({ state: "unknown", checks: {} });

function readResources(config?: string): Map<string, Resource> {
  const out = new Map<string, Resource>();
  if (!config || config.length > 50_000) return out;
  try {
    const given = JSON.parse(config) as Record<string, { url?: unknown; environment?: unknown }>;
    for (const [key, entry] of Object.entries(given)) {
      if (!LABEL.test(key) || typeof entry?.url !== "string" || typeof entry.environment !== "string" || !LABEL.test(entry.environment)) continue;
      let url: URL;
      try { url = new URL(entry.url); } catch { continue; }
      if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search) continue;
      out.set(key, { url, environment: entry.environment });
    }
  } catch { return out; }
  return out;
}

async function boundedJson(response: Response): Promise<unknown> {
  const limit = 64 * 1024;
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) return undefined;
  const reader = response.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) return undefined;
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { await reader.cancel().catch(() => undefined); }
}

/** 地址来自执行机的 XUANWU_RELEASE_VERIFIERS，项目策略只能引用已经登记的名字。 */
export function openReleaseProbe(config?: string, request: (url: URL, init: RequestInit) => Promise<Response> = fetch) {
  const resources = readResources(config);
  const run = async (verify: ReleaseProfile["verify"], environment: string | undefined, oid: string): Promise<ReleaseObservation> => {
    if (!verify || verify.adapter !== "version-json" || !OID.test(oid)) return unknown();
    const target = resources.get(verify.resource);
    if (!target || target.environment !== environment) return unknown();
    const url = new URL(target.url);
    url.searchParams.set("sourceOid", oid);
    url.searchParams.set("environment", target.environment);
    try {
      const result = await boundedJson(await request(url, {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(6000), headers: { accept: "application/json" },
      })) as Partial<ReleaseObservation> | undefined;
      if (!result || result.sourceOid !== oid || typeof result.runId !== "string" || !LABEL.test(result.runId)
          || !result.state || !STATES.includes(result.state)) return unknown();
      const checks = Object.fromEntries(verify.checks.flatMap(name => typeof result.checks?.[name] === "boolean" ? [[name, result.checks[name]]] : []));
      const served = result.servedVersion;
      return { sourceOid: oid, runId: result.runId, state: result.state, checks,
        ...(typeof served === "string" && OID.test(served) ? { servedVersion: served } : {}) };
    } catch { return unknown(); }
  };
  return Object.assign(run, { configured: resources.size > 0, supports: (verify: ReleaseProfile["verify"], environment: string | undefined) =>
    !!verify && verify.adapter === "version-json" && !!environment && resources.get(verify.resource)?.environment === environment });
}
