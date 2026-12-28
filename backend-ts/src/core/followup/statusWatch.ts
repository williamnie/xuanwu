import { MINUTE } from "../clock.ts";
import type { Package } from "../package.ts";
import { subjectVersion } from "../subjects.ts";
import { sourceKeyOf, type ReadWatchPage } from "./watchTypes.ts";

export interface StatusProfile { id: string; label: string; url: string; objectKey: string; targetVersion: string }
type StatusBody = { objectKey?: unknown; targetVersion?: unknown; observedAt?: unknown; health?: unknown };
interface Options {
  profiles(): StatusProfile[];
  now(): number;
  fetch?(url: string, options: RequestInit): Promise<Response>;
}
const limit = 32_000;
const retire = 5 * MINUTE;

/** 登记得对不对。对的才读，也才备份。 */
export function checked(profile: StatusProfile) {
  if (!profile || !/^[\w-]{1,80}$/.test(profile.id) || typeof profile.url !== "string" ||
    [profile.label, profile.objectKey, profile.targetVersion].some(one => typeof one !== "string" || !one.trim() || one.length > 160)) return undefined;
  try {
    const url = new URL(profile.url);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash ? { ...profile, url: url.href } : undefined;
  } catch { return undefined; }
}

async function readBody(response: Response) {
  const body = response.body;
  if (!body || !response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await body?.cancel();
    return undefined;
  }
  const reader = body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); return undefined; }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as StatusBody | null;
  } finally { reader.releaseLock(); }
}

/** 配置里明确登记过的状态地址，检查响应是谁、哪版、在何时观测。 */
export function statusWatchPackage(options: Options): Package {
  const profiles = () => {
    const raw = options.profiles();
    return Array.isArray(raw) ? raw.slice(0, 50).flatMap(one => checked(one) ?? []) : [];
  };
  const keyOf = (one: StatusProfile) => sourceKeyOf("status-json", one.id, subjectVersion([one.url, one.objectKey, one.targetVersion]));
  const get = options.fetch ?? fetch;
  return {
    id: "status-watch", actions: [],
    watchSources(key) {
      return profiles().filter(one => !key || key === keyOf(one)).map(profile => {
        const sourceKey = keyOf(profile), actorKey = sourceKeyOf("status-monitor", profile.id, sourceKey);
        const available = () => profiles().filter(one => keyOf(one) === sourceKey).length === 1;
        return { key: sourceKey, objectKey: profile.objectKey, label: profile.label, actors: [{ key: actorKey, label: profile.label }],
          async read({ signal }): Promise<ReadWatchPage> {
            const unknown = (reason: string): ReadWatchPage => ({ sourceKey, records: [], through: null, nextCursor: null, coverage: "unknown", reason });
            if (!available()) return unknown("登记的地址或版本已变");
            const response = await get(profile.url, {
              method: "GET", redirect: "error", cache: "no-store", credentials: "omit",
              headers: { accept: "application/json", "cache-control": "no-cache" },
              signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
            });
            const body = await readBody(response), now = options.now(), at = body?.observedAt;
            if (!available() || body?.objectKey !== profile.objectKey || body.targetVersion !== profile.targetVersion ||
              (body.health !== "healthy" && body.health !== "fault") || typeof at !== "number" || !Number.isSafeInteger(at) ||
              at > now || now - at > retire || Number(response.headers.get("age") ?? 0) > retire / 1000) {
              return unknown("状态页没能证明这是当前版本的新结果");
            }
            return { sourceKey, coverage: "complete", nextCursor: null, through: at, records: [{
              sourceKey, sourceId: subjectVersion([at, body.health]), occurredAt: at, actorKey, objectKey: profile.objectKey,
              targetVersion: profile.targetVersion, health: body.health, verified: true, evidenceRef: `${profile.label} 的状态记录`,
              text: body.health === "fault" ? "故障" : "正常",
            }] };
          },
        };
      });
    },
  };
}
