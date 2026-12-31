import type { Turn } from "../../turn.ts";
import { allowedClauses } from "./releaseWords.ts";
import type { Request } from "./changeRow.ts";
import type { ChangeFacts } from "./changeTypes.ts";

/** 独立核实的是线上版本，或同一仓库已成功的部署记录。分支、构建和代码助手自己报的结果都不算。 */
type Read = { version: string; env: string; site?: string; job?: string };
const reads = new WeakMap<Turn, Map<string, Read[]>>();
const envNames = /(?:^|[^a-z0-9])(production|prod|live|staging|stage|preprod|dev|development|testing|test|qa|uat)(?=[^a-z0-9]|$)|正式(?:环境|站)?|生产环境|开发环境|测试环境|预发环境/gi;
export function environment(name: string) {
  const keys = name.toLowerCase().match(envNames)?.map(one => one.replace(/^[^a-z\u4e00-\u9fff]/, ""));
  const environments = new Set(keys?.map(key => /^(?:prod|live|正式|生产)/.test(key) ? "prod"
    : /^(?:stage|staging|预发|preprod)/.test(key) ? "stage" : /^(?:开发|dev)/.test(key) ? "dev" : /^(?:test|测试)/.test(key) ? "test" : key));
  return environments.size === 1 ? [...environments][0] : undefined;
}
const page = (raw: string) => {
  const url = URL.parse(raw);
  return url && !url.username && !url.password && (url.protocol === "https:" ||
    url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) ? url : undefined;
};
const versionOf = (word: unknown) => typeof word === "string" && /^(?:[\da-f]{40}|[\da-f]{64})$/i.test(word) ? word.toLowerCase() : undefined;
const successful = (status: unknown) => status === "success" || status === "succeeded" || status === "deployed";

function observation(command: string, output: string): Read | undefined {
  // 不接受带管道、拼接、伪造输出选项或指定响应正文的命令。
  const plain = command.trim(), get = /^curl(?:\s+-[fsS]+)*\s+['"]?(https?:\/\/[^\s'"`$;&|<>]+)['"]?$/.exec(plain);
  const api = /^glab\s+api\s+['"]?\/?projects\/[\w.%:-]+\/(jobs|deployments)\/(\d+)['"]?(?:\s+--hostname\s+[\w.-]+)?$/.exec(plain);
  if (!get && !api) return;
  const url = get && page(get[1]);
  if (get && !url) return;
  const raw = output.split("\n\n【跑完了】")[0].trim();
  let data;
  try { data = JSON.parse(raw); } catch { return; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const target = typeof data.environment === "string" ? data.environment : data.environment?.name;
  if (url && typeof target === "string" && (!data.status || successful(data.status))) {
    const version = versionOf(data.servedVersion ?? data.version), env = environment(target);
    if (version && env && !plain.includes(version)) return { version, env, site: url.origin };
  }
  if (!successful(data.status) || api && String(data.id) !== api[2]) return;
  const run = data.deployable ?? data, job = typeof run.web_url === "string" && page(run.web_url);
  if (!job || !/\/-\/jobs\/\d+$/.test(job.pathname) || api?.[1] === "jobs" && !job.pathname.endsWith("/" + api[2])) return;
  const version = versionOf(run.commit?.id ?? data.sha), name = String(run.name ?? "");
  if (!version || !/(?:^|[-_: ])(?:deploy|release)(?:$|[-_: ])/i.test(name)) return;
  const env = environment(typeof target === "string" ? target : name);
  if (env && (!environment(name) || environment(name) === env)) return { version, env, job: job.host + job.pathname.split("/-/jobs/")[0] };
}

export function noteReleaseRead(turn: Turn, name: string, command: unknown, output: string) {
  if (turn.from !== "result" || name !== "run_command" || typeof command !== "string") return;
  const changes = turn.mails.filter(m => m.key?.startsWith("change:"));
  if (changes.length !== 1) return;
  const read = observation(command, output);
  if (!read) return;
  const attempt = changes[0].key!.slice("change:".length), map = reads.get(turn) ?? new Map<string, Read[]>();
  map.set(attempt, [...map.get(attempt) ?? [], read]);
  reads.set(turn, map);
}

function releaseClauses(original: string) {
  const words = original.split(/\n\n项目 [^\n]+ 的名片/, 1)[0];
  return allowedClauses(words).join(" ");
}

export function releaseEnvironment(original: string) {
  const positive = releaseClauses(original);
  // “从 app-dev 合入 main，发布到正式环境”里，app-dev 是来源分支。
  const targets = [...positive.matchAll(/(?:发布|部署|上线|发到|上到|上|deploy(?: to)?)\s*(?:到|至)?\s*(?:了)?\s*(生产环境|正式(?:环境|站)?|测试环境|开发环境|预发环境|prod(?:uction)?|staging|dev(?:elopment)?|testing|test|qa|uat)(?![a-z0-9])/gi)].map(match => match[1]);
  return environment(targets.length ? targets.join(" ") : positive.replace(/https?:\/\/\S+/g, ""));
}

export function sawRelease(turn: Turn | undefined, attempt: string, request: Request, before?: ChangeFacts, head?: string | null): boolean {
  if (!turn || !head) return false;
  const env = releaseEnvironment(request.original);
  const positive = releaseClauses(request.original);
  if (!env) return false;
  const sites = new Set(positive.match(/https?:\/\/[^\s，。；,;]+/g)?.map(raw => page(raw)?.origin).filter(Boolean));
  const repo = before?.remoteAddress?.replace(/^(?:https?|ssh):\/\//, "").replace(/^([^/:]+):(?=[^/])/, "$1/").replace(/\.git$/, "");
  return !!reads.get(turn)?.get(attempt)?.some(one => one.version === head && one.env === env &&
    (one.site ? sites.has(one.site) : !!repo && repo === one.job));
}
