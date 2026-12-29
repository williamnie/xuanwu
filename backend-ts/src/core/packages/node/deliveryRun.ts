import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { redactSensitiveText } from "../../../util/redact.ts";
import { Refused } from "../../turn.ts";
import type { EffectObservation, EffectPlan, EffectPrepared, EffectReceipt, EffectStart } from "../delivery/effectTypes.ts";

interface RunnerOptions {
  path: string;
  now(): number;
  inspect(plan: EffectPlan): Promise<EffectObservation>;
  authorized?(plan: EffectPlan, gateRef: string): boolean | Promise<boolean>;
  launch(plan: EffectPlan, finish: (reason?: string) => void, allow: () => Promise<boolean>): { stop(): Promise<number | string> };
}
interface Ready extends EffectPrepared { plan: EffectPlan }
interface Saved { node_id: string; gate_ref: string | null; prepare_id: string | null; digest: string | null; receipt_json: string; stop_requested: number }
const READY_MS = 30_000;
const ordered = (items: string[]) => [...items].sort();
const same = (left: string[], right: string[]) =>
  left.length === right.length && JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));
const key = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
/** 是不是同一个仓库。推的是点名的那个提交，现在打开的是哪个分支不管。 */
const repoOf = (repo: EffectPlan["repository"]) => [repo.root, repo.gitDir, repo.commonDir, repo.objectFormat];
const short = (why: string) => redactSensitiveText(why).slice(0, 500);

function validate(plan: EffectPlan, facts: EffectObservation): string {
  const { profile, target, oid } = plan;
  if (profile.trigger === "unknown" || profile.targetKey !== target.targetKey || profile.ref !== target.ref || profile.remoteName !== plan.remoteName
      || profile.trigger !== "none" && !profile.environment) throw new Refused("项目的上线方式或实际目标还没核清");
  if (target.targetKey !== facts.target.targetKey || target.ref !== facts.target.ref || JSON.stringify(repoOf(plan.repository)) !== JSON.stringify(repoOf(facts.repository))
      || plan.kind === "deploy" && oid !== facts.head || plan.remoteBefore !== facts.remoteBefore) throw new Refused("目录、版本或实际远端变了");
  if (!facts.strictAuthor) throw new Refused("无法确认接回原作者的那段会话");
  if (plan.kind === "push") {
    if (!facts.fastForward || !facts.remoteBefore || facts.remoteBefore === oid || !plan.range.length || !same(facts.range, plan.range))
      throw new Refused("这次出站的提交和卡上列的不一样了");
  } else {
    const build = facts.build;
    if (profile.trigger !== "manual" || facts.remoteBefore !== oid || !profile.build || !build?.clean || build.extras.length
        || !same(profile.build.paths, build.inputs) || !build.digest) throw new Refused("打包目录或打包材料和已核对的版本对不上");
  }
  return key([plan.effectId, plan.deliveryId, plan.rev, plan.attemptId, plan.candidateId, plan.nodeId, plan.kind,
    plan.author, plan.oid, plan.remoteName, plan.target.targetKey, plan.target.ref,
    facts.remoteBefore, ordered(facts.range), repoOf(plan.repository), profile, plan.nodeBlock, facts.build?.digest ?? null]);
}

/** 准备只取证，开始才领取一次。进程或回执不明时，不把旧动作变成新动作。 */
export function openDeliveryRun(options: RunnerOptions) {
  const prepared = new Map<string, Ready>();
  const running = new Map<string, ReturnType<RunnerOptions["launch"]>>();
  let closed = false, sqlite: Database | undefined;
  const db = () => {
    if (closed) throw new Error("执行机已经关闭");
    if (sqlite) return sqlite;
    sqlite = new Database(options.path, { create: true });
    chmodSync(options.path, 0o600);
    sqlite.run("pragma journal_mode=wal");
    sqlite.run("pragma synchronous=full");
    sqlite.run(`create table if not exists effect_receipts (
      effect_id text primary key not null, node_id text not null, binding_json text,
      gate_ref text, prepare_id text, digest text, stop_requested integer not null default 0,
      receipt_json text not null, updated_at integer not null
    )`);
    return sqlite;
  };
  const receipt = (effectId: string, nodeId: string, state: EffectReceipt["state"], reason?: string, stopped?: true): EffectReceipt =>
    ({ effectId, nodeId, state, observedAt: options.now(), ...(reason ? { reason } : {}), ...(stopped ? { stopped } : {}) });
  const saved = (effectId: string) => db().query("select * from effect_receipts where effect_id=?").get(effectId) as Saved | null;
  const status = (effectId: string, nodeId: string): EffectReceipt => {
    const row = saved(effectId);
    if (!row || row.node_id !== nodeId) return receipt(effectId, nodeId, "unknown");
    const known = JSON.parse(row.receipt_json) as EffectReceipt;
    return (known.state === "running" || known.state === "accepted") && !running.has(effectId)
      ? receipt(effectId, nodeId, "unknown", "原进程的执行情况不明") : known;
  };
  const insert = (ask: Pick<EffectStart, "effectId" | "nodeId">, state: EffectReceipt, start?: EffectStart, plan?: EffectPlan, stopped = false) =>
    db().run("insert or ignore into effect_receipts values (?,?,?,?,?,?,?,?,?)",
      [ask.effectId, ask.nodeId, plan ? JSON.stringify(plan) : null, start?.gateRef ?? null, start?.prepareId ?? null,
        start?.factsDigest ?? null, Number(stopped), JSON.stringify(state), options.now()]).changes === 1;
  const replay = (ask: EffectStart): EffectReceipt | undefined => {
    const row = saved(ask.effectId);
    if (!row) return undefined;
    if (row.node_id !== ask.nodeId || !row.stop_requested && (row.gate_ref !== ask.gateRef || row.prepare_id !== ask.prepareId || row.digest !== ask.factsDigest)) {
      return receipt(ask.effectId, ask.nodeId, "unknown", "动作编号的绑定对不上");
    }
    return status(ask.effectId, ask.nodeId);
  };
  const write = (state: EffectReceipt, stop?: boolean) => {
    db().run("update effect_receipts set receipt_json=?, updated_at=?, stop_requested=max(stop_requested,?) where effect_id=? and node_id=?",
      [JSON.stringify(state), options.now(), Number(!!stop), state.effectId, state.nodeId]);
  };
  return {
    async prepare(plan: EffectPlan): Promise<EffectPrepared> {
      if (saved(plan.effectId)) throw new Refused("这个动作已有回执，先核对上一次");
      const draft = structuredClone(plan);
      const factsDigest = validate(draft, await options.inspect(draft));
      if (closed || saved(draft.effectId)) throw new Refused("动作已经停下或被领取");
      const now = options.now(), prepareId = randomUUID(), expiresAt = now + READY_MS;
      for (const [id, ready] of prepared) if (ready.expiresAt <= now) prepared.delete(id);
      if (prepared.size >= 200) throw new Refused("待核对的动作太多，请等一会");
      prepared.set(prepareId, { plan: draft, prepareId, expiresAt, factsDigest });
      return { prepareId, expiresAt, factsDigest, nodeNow: now };
    },
    async start(ask: EffectStart, authorize?: () => boolean | Promise<boolean>): Promise<EffectReceipt> {
      const { effectId, nodeId, prepareId, factsDigest, gateRef, expiresAt } = ask;
      const found = replay(ask);
      if (found) return found;
      const ready = prepared.get(prepareId), plan = ready?.plan;
      const notStarted = (why: string) => {
        if (closed) return receipt(effectId, nodeId, "unknown");
        const state = receipt(effectId, nodeId, "notStarted", short(why));
        if (ready?.plan.effectId === effectId) prepared.delete(prepareId);
        return insert(ask, state, ask, plan) ? state : replay(ask) ?? state;
      };
      if (!ready || !plan || plan.effectId !== effectId || plan.nodeId !== nodeId || ready.factsDigest !== factsDigest) return notStarted("这次准备号或动作版本对不上");
      const fresh = () => !closed && Number.isSafeInteger(expiresAt) && options.now() < expiresAt && expiresAt <= ready.expiresAt
        && /^A[1-9][0-9]{0,15}$/.test(gateRef);
      const valid = async () => fresh() && (await (authorize?.() ?? options.authorized?.(plan, gateRef))) === true && fresh();
      if (!await valid()) return notStarted("准许收回了，或者准备已过期");
      try {
        if (validate(plan, await options.inspect(plan)) !== factsDigest) return notStarted("重新核对时，实际范围变了");
      } catch (error) {
        return notStarted(error instanceof Refused ? error.message : "重新取证失败");
      }
      if (closed) return receipt(effectId, nodeId, "unknown");
      const current = replay(ask);
      if (current) return current;
      if (prepared.get(prepareId) !== ready || !await valid() || prepared.get(prepareId) !== ready || saved(effectId)) {
        return replay(ask) ?? notStarted("准许收回了，或者准备已过期");
      }
      prepared.delete(prepareId);
      const accepted = receipt(effectId, nodeId, "accepted");
      if (!insert(ask, accepted, ask, plan)) return replay(ask) ?? receipt(effectId, nodeId, "unknown");
      let ended = false, permitted = false;
      const finish = (reason?: string) => {
        if (closed || ended) return;
        ended = true;
        running.delete(effectId);
        write({ ...receipt(effectId, nodeId, "ended", reason && short(reason)), permitted });
      };
      try {
        const active = options.launch(plan, finish, async () => {
          if (closed || ended || !await valid() || closed || ended || saved(effectId)?.stop_requested) return false;
          permitted = true;
          write({ ...receipt(effectId, nodeId, "running"), permitted });
          return true;
        });
        if (!ended) { running.set(effectId, active); write(receipt(effectId, nodeId, "running")); }
      } catch { write(receipt(effectId, nodeId, "unknown", "没法确认是否已经开始")); }
      return status(effectId, nodeId);
    },
    status,
    async stop(effectId: string, nodeId: string): Promise<EffectReceipt> {
      for (const [id, ready] of prepared) if (ready.plan.effectId === effectId && ready.plan.nodeId === nodeId) prepared.delete(id);
      const no = receipt(effectId, nodeId, "notStarted", "开始前已停", true);
      if (insert({ effectId, nodeId }, no, undefined, undefined, true)) return no;
      const row = saved(effectId);
      if (row?.node_id !== nodeId) return receipt(effectId, nodeId, "unknown");
      const known = status(effectId, nodeId);
      if (known.state === "notStarted" || known.state === "ended") return known;
      write(receipt(effectId, nodeId, "unknown", "已要求停，尚未确认"), true);
      const active = running.get(effectId);
      if (!active || await active.stop().catch(() => 1) !== 0 || closed) return receipt(effectId, nodeId, "unknown", "尚未确认停下");
      running.delete(effectId);
      const stopped = receipt(effectId, nodeId, "ended", "已确认停下，仍须查对外结果", true);
      write(stopped, true);
      return stopped;
    },
    close() {
      if (closed) return;
      closed = true;
      prepared.clear();
      for (const active of running.values()) void active.stop().catch(() => undefined);
      running.clear();
      sqlite?.close();
    },
  };
}
