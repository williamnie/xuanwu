import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../clock.ts";
import { MATTER_VERSION, type ChatFact, type Conversation, type Fact, type MatterSnapshot, type SourceBatch, type SourceMessage } from "../matters/contracts.ts";
import { workshop } from "../packages/delivery/shopFixture.ts";

const at = (time: string) => Date.parse(`2027-03-08T${time}+08:00`);
const v = MATTER_VERSION;
const channel = { source: "fake-dws", accountKey: "owner-1" };
const target = { ...channel, chatKey: "C1", recipientKey: "P1" };

/** 固定身份、提交时间和树内容。假执行器只在临时目录合 A，假 CI 读本地裸库的 app-dev。 */
function release() {
  const dir = mkdtempSync(join(tmpdir(), "meng-hao-"));
  try {
    const repo = workshop(dir);
    const commit = (time: string, ...args: string[]) => {
      const date = new Date(at(time)).toISOString();
      const result = Bun.spawnSync(["git", ...args], { cwd: dir, env: {
        PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
        GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      } });
      if (result.exitCode) throw new Error(result.stderr.toString());
      return repo.head();
    };
    repo.git("init", "-qb", "app-dev", "--object-format=sha1");
    commit("11:00:00", "commit", "--allow-empty", "-qm", "base");
    repo.git("switch", "-qc", "A");
    repo.write("banner.txt", "A\n");
    repo.git("add", "banner.txt");
    const a = commit("11:30:00", "commit", "-qm", "A");
    repo.git("switch", "-q", "app-dev");
    const m = commit("11:57:00", "merge", "--no-ff", "-qm", "merge A", "A");
    repo.git("clone", "-q", "--bare", "--no-local", ".", "remote.git");
    const remote = workshop(join(dir, "remote.git"));
    const commitId = remote.git("rev-parse", "refs/heads/app-dev");
    const ok = remote.git("rev-parse", commitId + "^2") === a && remote.git("show", commitId + ":banner.txt") === "A";
    return { a, m, ci: { commit: commitId, servedVersion: ok ? commitId : null, state: ok ? "succeeded" as const : "failed" as const } };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** 输入夹具，不附判断答案。给各阶段回放时只取当时已到达的前缀。 */
export function mengHao() {
  const { a, m, ci } = release();
  const clock = new FakeClock(at("11:36:17"));
  const stamp = (time: string, nativeId: string) => {
    clock.set(at(time));
    return { v, nativeId, revision: "1", occurredAt: clock.now(), receivedAt: clock.now() };
  };
  const chat = (time: string, id: string, chatKey: string, owner: boolean, text: string): ChatFact => ({
    ...stamp(time, id), ...channel, kind: "chat", chatKey, ref: "fake-dws:" + id,
    actorKey: owner ? "owner-1" : "P1", recipientKey: owner ? "P1" : "owner-1",
    direction: owner ? "outgoing" : "incoming", origin: owner ? "owner" : "other", text,
  });
  const system = (time: string, id: string, source: string) => ({
    ...stamp(time, id), source, accountKey: "fixture", actorKey: source, chatKey: null,
    origin: "program" as const, ref: source + ":" + id,
  });
  const request = chat("11:36:17", "e1", "C1", false, `麻烦把 A 分支的 ${a} 发到 DEV`);
  const facts: Fact[] = [
    request, { ...request },
    chat("11:37:00", "e2", "C2", true, "收到，晚点给你"),
    { ...system("11:39:00", "g1", "gate"), kind: "approval", grantRef: "gate:g1", purpose: "deploy" },
    { ...system("11:58:00", "ci1", "fake-ci"), kind: "delivery", attemptRef: "fixture:attempt:1", rev: 1, environment: "DEV", ...ci },
    { ...system("11:58:36", "draft1", "fake-tool"), kind: "draft", rev: 1, target: { ...target }, state: "failed" },
    chat("13:51:00", "e3", "C2", true, `A 已部署到 DEV，版本是 ${m}`),
    chat("13:51:01", "e4", "C2", false, "谢谢"),
  ];
  return { version: "meng-hao/v1" as const, a, m, facts, chat: chatBatch(facts) };
}

function chatBatch(facts: Fact[]): SourceBatch {
  const messages: SourceMessage[] = facts.filter(f => f.kind === "chat")
    .map(({ v, kind, source, accountKey, ...message }) => ({ ...message, visibility: "allowed" }));
  const stream = { ...channel, objectKey: "chat" };
  const last = messages.at(-1);
  return { v, ...stream, messages, next: {
    ...stream, cursor: last?.nativeId ?? null, coveredThrough: last?.occurredAt ?? null, gap: null,
  } };
}

/**
 * H 取 chat（保留重复投递），C 取 snapshot 和 facts，A 取 snapshot 和 conversation。
 * 判断与计划由考题单独提供。只描述固定剧本的已知归属，不调用任一路待测实现。
 */
export function mengHaoAt(sample: ReturnType<typeof mengHao>, through: number) {
  const visible = sample.facts.filter(f => f.receivedAt <= through);
  if (!visible.length) throw new Error("同事的请求还没到");
  const chat = chatBatch(visible);
  // v1 第二条固定是 e1 的重投。作为独立输入，不借 H 的去重结果算 C/A 的材料。
  const facts = visible.filter((_, i) => i !== 1);
  const events = facts.map(({ source, accountKey, kind, nativeId, revision }, i) => ({
    seq: i + 1, evidence: { source, accountKey, kind, nativeId, revision }, status: "pending" as const,
  }));
  const last = new Map<string, string>();
  for (const f of facts) if (f.kind === "chat") last.set(f.chatKey, f.nativeId);
  const watermarks = Array.from(last, ([chatKey, version]) => ({ ...channel, chatKey, version }));
  const snapshot: MatterSnapshot = {
    v, matterId: "M1", rev: 1, goal: "把 A 上到 DEV", state: "open", lastSeq: events.length, decidedSeq: 0,
    watermarks, events, intents: [], obligations: [],
  };
  const conversation: Conversation = {
    request: events[0].evidence, original: target, current: { ...target }, watermarks, facts, gap: null,
  };
  return structuredClone({ chat, facts, snapshot, conversation });
}
