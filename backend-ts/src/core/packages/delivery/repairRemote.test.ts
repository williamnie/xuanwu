import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core } from "../../core.ts";
import { readHandover, type HandoverFields } from "../node/handover.ts";
import { ChangeLooks } from "./changeCapture.ts";
import type { ChangeRow, Request } from "./changeRow.ts";
import type { ChangeFacts, ChangeTransport } from "./changeTypes.ts";
import { startFacts } from "./handover.ts";
import { workshop } from "./shopFixture.ts";

// #46：初次基线 → 早前认领 → 主人推过的版本 → 本轮返工。另有不在当前工作分支上的远端提交。
const target = { nodeId: "local", cwd: "~/repo" };
let home: string, base: string, old: string, start: string, fresh: string, later: string, sibling: string, facts: ChangeFacts;
const read = (fields: HandoverFields = {}) => readHandover({ v: 1, ...target, block: [], ...fields },
  { home, work: join(home, "work"), rules: {}, log() {} });
beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "repair-remote-")));
  const repo = workshop(join(home, "repo"));
  mkdirSync(repo.path);
  repo.git("init", "-qb", "main");
  repo.git("config", "user.name", "Fixture");
  repo.git("config", "user.email", "test@example.invalid");
  repo.git("remote", "add", "origin", join(home, "remote"));
  const commit = (subject: string) => {
    repo.write("unit", subject);
    return repo.commit(subject, "unit");
  };
  base = commit("初始");
  const owned = Array.from({ length: 6 }, (_, i) => commit("前几轮认领 " + i));
  old = owned.at(-1)!;
  start = commit("主人在返工前推送");
  const seen = await read({ base });
  if (!seen.ok) throw new Error(seen.reason);
  facts = { ...startFacts(seen, base, owned), remoteKey: "key", remoteAddress: "registered" };
  fresh = commit("本轮认领");
  repo.git("switch", "-qc", "later");
  later = commit("在本轮之后推送");
  repo.git("switch", "-qc", "sibling", start);
  sibling = commit("独立分叉");
  repo.git("switch", "-q", "main");
});
afterAll(() => rmSync(home, { force: true, recursive: true }));

const request: Request = { source: "issue", issue: { id: 46, rev: 1 }, target, act: "A1", limit: "commit",
  task: "补做", original: "补做", dispatch: "local", args: {}, from: { byOwner: true } };
function intent(head: string | null | undefined, key = "key", otherRepo = false) {
  const transport: ChangeTransport = {
    changeTarget: () => target, inspectTarget: async () => { throw new Error("不读取工作区材料"); },
    changeRemote: async (_, __, expected) => expected && head === undefined ? undefined :
      { key, address: "registered", ...(expected ? { head } : {}) },
    changeHandover: async (_, fields) => {
      const seen = await read(fields);
      if (otherRepo && seen.ok && fields?.tip) seen.repository.gitDir += "/other";
      return seen;
    },
  };
  const core = { store: { get: () => ({ baseline_json: JSON.stringify(facts) }) } } as unknown as Core;
  return new ChangeLooks(core, transport, new AbortController().signal);
}

async function collect(head: string | null | undefined, before: string | null | undefined, key?: string, otherRepo?: boolean) {
  const attempt = { baseline_json: JSON.stringify({ ...facts, remoteBefore: before }), profile_json: null };
  const out = await intent(head, key, otherRepo).collect({ delivery_id: "original", rev: 1 } as ChangeRow, request, attempt,
    { ok: true, said: "提交：" + fresh });
  if ("later" in out) throw new Error(out.later);
  return out;
}

test("补做的远端快照认同一地址，首次派单和允许直接推送不多查远端版本", async () => {
  for (const [own, dispatch, expected] of [[[old], "local", start], [[old], "hold", start], [[], "local", undefined], [[old], "push", undefined]] as const) {
    const before: ChangeFacts = { ...facts, own: [...own], remoteKey: undefined, remoteAddress: undefined };
    await intent(start).rememberRemote(target, before, { ...request, dispatch });
    expect(before.remoteKey).toBe("key");
    expect(before.remoteBefore).toBe(expected);
  }
});

test("原卡续做不把已推历史和中间提交当成这轮擅自推送，并保留完整评审归属", async () => {
  for (const head of [start, old]) {
    const out = await collect(head, head);
    expect(out.reason).toBeUndefined();
    expect(out.candidate.outbound).toBe("unchanged");
    expect(out.candidate.commits?.map(c => c.oid)).toEqual([...facts.own!, fresh]);
  }
  // 老记录或开工查远端失败不能靠累计归属猜测。
  expect((await collect(start, undefined)).reason).toBeUndefined();
});

test("远端已有六笔返工和后续无关提交，再交回原任务只复核，不因历史认领而拦下", async () => {
  const before = { ...facts };
  const noCommit = { ...request, limit: "local" } as const;
  await intent(start).rememberRemote(target, before, noCommit);
  // 完成核对时使用持久化后读回的开工快照，不依赖进程内状态。
  const attempt = { baseline_json: JSON.stringify(before), profile_json: null };
  const row = { delivery_id: "original", rev: 1 } as ChangeRow;
  const out = await intent(start).collect(row, noCommit, attempt,
    { ok: true, said: "没提交：已复核原卡" });
  if ("later" in out) throw new Error(out.later);
  expect(out.reason).toBeUndefined();
  expect(out.candidate.commits?.map(one => one.oid)).toEqual(facts.own!);
  expect(out.candidate.outbound).toBe("unchanged");
  const added = await intent(start).collect(row, noCommit, attempt, { ok: true, said: "提交：" + fresh });
  if ("later" in added) throw new Error(added.later);
  expect(added.reason).toContain("不要提交");
  expect(added.reason).toContain(fresh.slice(0, 7));
  expect(added.reason).not.toContain(old.slice(0, 7));
});

test("本轮认领提交或它的后续已到远端就拦，旧提交本轮才被推也拦", async () => {
  for (const [head, before] of [[fresh, start], [fresh, undefined], [later, start], [old, base], [old, null]]) {
    const out = await collect(head, before);
    expect(out.candidate.outbound).toBe("changed");
    expect(out.reason).toContain("远端");
  }
});

test("已推旧版之后的独立分叉不含返工，目标变化或无法查证不报已推", async () => {
  const out = await collect(sibling, start);
  expect(out.reason).toBeUndefined();
  expect(out.candidate.otherRemoteHead).toBe(sibling);
  for (const probe of [collect(undefined, start), collect(fresh, start, "wrong"), collect(later, start, "key", true)]) {
    const result = await probe;
    expect(result.candidate.outbound).toBe("unknown");
    expect(result.reason).toBeUndefined();
  }
});
