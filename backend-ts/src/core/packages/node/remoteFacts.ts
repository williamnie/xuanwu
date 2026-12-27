import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { GitIdentity, InspectReason, InspectResult } from "./deliveryWire.ts";
import { gitAt, InspectionError } from "./inspectTarget.ts";

interface Input { nodeId: string; cwd: string; block: string[]; remoteName: string; ref: string; oid: string; resolveOnly?: true; expectedTargetKey?: string; originOid?: string; observeOnly?: true }
export interface RemoteTarget { targetKey: string; displayAddress: string; ref: string }
export type RemoteFacts =
  | { ok: false; reason: InspectReason }
  | { ok: true; target: RemoteTarget; identity: GitIdentity; remoteBefore?: string | null; range?: string[]; authorRange?: string[]; fastForward?: boolean };
export interface RemoteFactsOptions {
  inspect(input: unknown): Promise<InspectResult>;
  /** 只有隔离夹具能使用本机裸仓库。生产调用方不传。 */
  fixture?(path: string): boolean;
  networkHome?: string;
  signal?: AbortSignal;
}
interface Address { address: string; protocol: "file" | "https" | "ssh"; targetKey: string; displayAddress: string }
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_RANGE = 1024;
const fail = (reason: InspectReason): never => { throw new InspectionError(reason); };
const keyOf = (fields: unknown) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const keys = new Set(["nodeId", "cwd", "block", "remoteName", "ref", "oid", "resolveOnly", "expectedTargetKey", "originOid", "observeOnly"]);
function parse(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(one => !keys.has(one))) return fail("denied");
  const input = value as Input;
  if (typeof input.nodeId !== "string" || !/^[\w-]{1,100}$/.test(input.nodeId)
      || typeof input.cwd !== "string" || !input.cwd || input.cwd.length > 2048
      || !Array.isArray(input.block) || input.block.length > 256
      || typeof input.remoteName !== "string" || !/^[a-zA-Z0-9][\w.-]{0,99}$/.test(input.remoteName)
      || typeof input.ref !== "string" || !/^refs\/heads\/[\w./-]{1,500}$/.test(input.ref)
      || typeof input.oid !== "string" || !OID.test(input.oid)
      || input.resolveOnly !== undefined && input.resolveOnly !== true
      || input.observeOnly !== undefined && input.observeOnly !== true
      || input.originOid !== undefined && !OID.test(input.originOid)
      || input.expectedTargetKey !== undefined && !/^[0-9a-f]{64}$/.test(input.expectedTargetKey)) return fail("denied");
  return input;
}
function addressOf(raw: string, fixture?: RemoteFactsOptions["fixture"]): Address {
  if (!raw || raw.length > 2048 || /[\x00-\x20\x7f]/.test(raw) && !isAbsolute(raw)) return fail("denied");
  if (isAbsolute(raw)) {
    if (!fixture?.(raw)) return fail("denied");
    const path = realpathSync(raw);
    if (path !== raw || !fixture(path)) return fail("denied");
    return { address: path, protocol: "file", targetKey: keyOf(["fixture", path]), displayAddress: "本地测试仓库" };
  }
  const scp = /^([A-Za-z0-9._-]+)@([A-Za-z0-9.-]+):([^/?#].*)$/.exec(raw);
  const value = scp ? `ssh://${scp[1]}@${scp[2]}/${scp[3]}` : raw;
  let url: URL;
  try { url = new URL(value); } catch { return fail("unsupported"); }
  const protocol = url.protocol.slice(0, -1);
  if (protocol !== "https" && protocol !== "ssh") return fail("unsupported");
  if (!value.startsWith(`${protocol}://`)) return fail("unsupported");
  if (!url.hostname || url.password || url.search || url.hash || (protocol === "https" && url.username)
      || protocol === "ssh" && (!url.username || !/^[A-Za-z0-9._-]{1,80}$/.test(url.username))
      || !/^\/[A-Za-z0-9._/-]+$/.test(url.pathname) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(raw)
      || /[?#%\\]/.test(raw)) return fail("denied");
  const host = url.hostname.toLowerCase(), port = url.port || (protocol === "https" ? "443" : "22");
  const targetKey = keyOf([protocol, host, port, url.pathname, url.username, !!scp]);
  const displayAddress = scp ? `${host}:${url.pathname.slice(1)}` : `${protocol}://${host}${url.port ? ":" + url.port : ""}${url.pathname}`;
  return { address: raw, protocol, displayAddress, targetKey };
}

async function tip(target: Address, ref: string, options: RemoteFactsOptions): Promise<string | null> {
  const run = (args: string[]) => new Promise<{ code: number; output: string }>((resolve, reject) => {
    const allowed = target.protocol, ssh = "ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ClearAllForwardings=yes";
    execFile("git", args, {
      cwd: "/", timeout: 6000, signal: options.signal, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: 65536,
      env: { PATH: process.env.PATH, HOME: options.networkHome, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: ssh, GIT_ALLOW_PROTOCOL: allowed, GIT_OPTIONAL_LOCKS: "0" },
    }, (error, output) => {
      if (!error || error.code === 2) resolve({ code: error ? 2 : 0, output });
      else reject(new InspectionError(error.killed || options.signal?.aborted ? "timeout" : "unknown"));
    });
  });
  const { code, output } = await run(["-c", "http.followRedirects=false", "-c", "credential.helper=", "ls-remote", "--exit-code", "--refs", "--", target.address, ref]);
  if (code === 2 && !output.trim()) return null;
  const lines = output.trimEnd().split("\n"), [oid, observed] = lines[0].split("\t");
  if (code !== 0 || lines.length !== 1 || !OID.test(oid) || observed !== ref) return fail("unknown");
  return oid;
}

/** 只查目标和完整出站范围，永远不执行推送。 */
export async function readRemoteFacts(value: unknown, options: RemoteFactsOptions): Promise<RemoteFacts> {
  try {
    const input = parse(value);
    const { nodeId, cwd, block, remoteName, ref, oid, resolveOnly, expectedTargetKey, originOid, observeOnly } = input;
    const got = await options.inspect({ v: 1, probeId: randomUUID(), nodeId, cwd, block, kind: "local" });
    if (!got.ok) return fail(got.reason);
    if (got.kind !== "local") return fail("unknown");
    const { root, gitDir, commonDir, branch, head, objectFormat } = got.facts;
    const identity = { root, gitDir, commonDir, branch, head, objectFormat };
    if (!observeOnly && (branch !== ref || (!resolveOnly && head !== oid))) return fail("changed");
    const git = gitAt(root, gitDir, options.signal);
    await git(["check-ref-format", ref], "denied");
    const get = async (key: string) => (await git(["config", "--null", "--get-all", key], "unknown", true))
      ?.toString("utf8").split("\0").slice(0, -1) ?? [];
    const writes = await get(`remote.${remoteName}.pushurl`);
    const urls = writes.length ? writes : await get(`remote.${remoteName}.url`);
    if (urls.length !== 1) return fail("unsupported");
    const expanded = (await git(["remote", "get-url", "--push", "--all", remoteName], "unsupported"))!.toString("utf8").replace(/\n$/, "");
    if (expanded !== urls[0]) return fail("unsupported");
    let address: Address;
    try { address = addressOf(expanded, options.fixture); }
    catch (error) { return fail(error instanceof InspectionError ? error.reason : "unknown"); }
    const target: RemoteTarget = { targetKey: address.targetKey, displayAddress: address.displayAddress, ref };
    if (expectedTargetKey && target.targetKey !== expectedTargetKey) return fail("changed");
    if (resolveOnly) return { ok: true, target, identity };
    if (!expectedTargetKey) return fail("denied");
    const remoteBefore = await tip(address, ref, options);
    if (observeOnly) return { ok: true, target, identity, remoteBefore };
    if (existsSync(join(gitDir, "shallow"))) return fail("missingObject");
    if (remoteBefore && !await git(["merge-base", "--is-ancestor", remoteBefore, oid], "missingObject", true)) {
      return { ok: true, target, identity, remoteBefore, range: [], fastForward: false };
    }
    const list = async (start: string | null) => {
      const rev = start ? `${start}..${oid}` : oid;
      const log = (await git(["rev-list", "--topo-order", "--reverse", `--max-count=${MAX_RANGE + 1}`, rev, "--"]))!.toString("utf8").trim();
      const range = log ? log.split("\n") : [];
      if (range.length > MAX_RANGE) return fail("tooLarge");
      if (range.some(one => !OID.test(one))) return fail("unknown");
      return range;
    };
    const range = await list(remoteBefore);
    if (originOid && !await git(["merge-base", "--is-ancestor", originOid, oid], "missingObject", true)) return fail("changed");
    const authorRange = originOid ? await list(originOid) : undefined;
    return { ok: true, target, identity, remoteBefore, range, authorRange, fastForward: true };
  } catch (error) { return { ok: false, reason: error instanceof InspectionError ? error.reason : "unknown" }; }
}
