import type { Core } from "../../core.ts";
import { Refused } from "../../turn.ts";
import type { InspectReason } from "../node/deliveryWire.ts";
import { type Candidate, candidateOf, type ExactFacts, factsKey, originalFacts, sameRepository, unread, viewFacts } from "./changeEvidence.ts";
import { checkEditedRemote, checkRemoteCommits } from "./changeRequest.ts";
import { type ChangeRow, type EditReceipt, exacting, heldBack, type Request } from "./changeRow.ts";
import type { ChangeFacts, ChangeTarget, ChangeTransport } from "./changeTypes.ts";
import { branchName, halfDone, handedOver, lacks, startFacts, stopped } from "./handover.ts";
import { direct } from "./agentDispatch.ts";
import { already, gone, pushTrouble } from "./shipping.ts";

/** 这几样过一会儿再看就好，不当成没做成。 */
const LATER = new Set(["offline", "timeout", "changed", "unknown"]);
type Collected = { candidate: Candidate; start: ChangeFacts; reason?: string } | { later: InspectReason };
/** 验过以后怎么往下走。then 是接在结果后面的那半句。 */
interface Next { phase: "delivered" | "ready" | "blocked"; then: string; only?: "deploy" }

/** 开工前、交活时、验完以后，各去仓库看一眼。平常只看提交；接手和复测不提交，照旧逐个文件比。 */
export class ChangeLooks {
  constructor(private readonly core: Core, private readonly transport: ChangeTransport, private readonly signal: AbortSignal) {}

  private async exact(row: ChangeRow, { target }: Request): Promise<ExactFacts> {
    return viewFacts(await this.transport.inspectTarget({ v: 1, nodeId: target.nodeId, cwd: target.cwd, block: [], deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id,
      kind: "local", includeDirty: true }, this.signal));
  }

  /** 前几轮：补做的接着自己上一轮，看板重新排队的接着上一个没做完的活。own 是已经认下的提交。 */
  private earlier(row: ChangeRow, { resume, source, limit }: Request) {
    const { store } = this.core;
    // 只补验、不提交时续用会话，基线从这次开工算，不能把上次未核清的提交算成本轮新提交。
    const left = resume && !(source === "chat" && limit === "local")
      ? store.get<ChangeRow>(`select d.* from deliveries d join delivery_attempts a on a.delivery_id=d.delivery_id and a.rev=d.rev
        where a.job_ref=? and d.kind='change' and d.phase not in ('delivered','manual')`, resume.jobRef) : undefined;
    const rounds = [left, row].flatMap(one => one ? store.all<{ baseline_json: string | null; snapshot_json: string | null }>(`select a.baseline_json,c.snapshot_json from delivery_attempts a
      left join delivery_candidates c on c.candidate_id=a.candidate_id where a.delivery_id=? and a.rev=? order by a.rowid`, one.delivery_id, one.rev) : [])
      .map(one => ({ start: one.baseline_json ? JSON.parse(one.baseline_json) as ChangeFacts : undefined, got: one.snapshot_json ? JSON.parse(one.snapshot_json) as Candidate : undefined }));
    const mine = originalFacts(store, row), last = rounds.findLast(one => one.got)?.got;
    return { again: !!mine, first: mine ?? (left && originalFacts(store, left)), last,
      own: [...new Set(rounds.flatMap(({ start, got }) => [...start?.own ?? [], ...got?.commits?.map(one => one.oid) ?? []]))] };
  }

  async start(row: ChangeRow, request: Request): Promise<ChangeFacts> {
    const { again, first, last, own } = this.earlier(row, request);
    if (exacting(request)) {
      const now = await this.exact(row, request);
      if (again && last && factsKey(last) !== factsKey(now)) throw new Refused("补做前工作区已经变了，需要重新核对");
      return now;
    }
    const base = first && (first.base === undefined ? first.head : first.base), branch = last?.branch ?? first?.branch ?? null;
    const ask = (from?: string | null) => this.transport.changeHandover(request.target, from === undefined ? {} : { base: from, ...(branch ? { branch } : {}) });
    let seen = await ask(base);
    // 上一个活的起点已经不在了，就当新活从现在算起。
    if (!seen.ok && !again && base !== undefined) seen = await ask();
    if (!seen.ok) throw new Refused(unread(seen.reason));
    const { repository: now } = seen;
    if (first && base !== undefined && first.root === now.root && branch === now.branch) {
      const facts = startFacts(seen, base, own), half = halfDone(last, facts);
      return { ...facts, ...(half.length ? { half } : {}) };
    }
    if (again) throw new Refused(`目录现在打开的是 ${branchName(now.branch)}，这件活的提交在 ${branchName(branch)} 上。切回去再接着补`);
    return startFacts({ ...seen, commits: [] }, now.head);
  }

  /** 首次派单只记目标。接回历史提交时，另记本轮开工前远端已有的版本。 */
  async rememberRemote(target: ChangeTarget, before: ChangeFacts, request: Request) {
    const origin = await this.transport.changeRemote?.(target, before).catch(() => undefined);
    if (!origin) return;
    before.remoteKey = origin.key;
    before.remoteAddress = origin.address;
    if (before.own?.length && !direct(request)) {
      const remote = await this.transport.changeRemote?.(target, before, origin.key).catch(() => undefined);
      if (remote?.key === origin.key && remote.address === origin.address && remote.head !== undefined) before.remoteBefore = remote.head;
    }
  }

  /** 交活时收下的。那台没连着、没回音就过一会儿再看。 */
  async collect(row: ChangeRow, request: Request, attempt: { baseline_json: string; profile_json: string | null }, receipt: EditReceipt): Promise<Collected> {
    const { transport } = this, { target } = request, first = originalFacts(this.core.store, row);
    if (!first) throw new Refused("第一次开工时的记录找不到了");
    if (exacting(request)) {
      const before = first as ExactFacts, after = await this.exact(row, request);
      if (!sameRepository(before, after) || after.hasRemote !== before.hasRemote) throw new Refused("仓库、分支或远端已变化，需要重新核对");
      const exact = candidateOf(before, after, request.takeover?.owns);
      const candidate = { ...exact, outbound: await checkEditedRemote(transport, target, exact, before, attempt.profile_json) };
      return { candidate, start: before, reason: heldBack({ request, receipt, before, after, candidate }) };
    }
    const start = JSON.parse(attempt.baseline_json) as ChangeFacts, base = start.base === undefined ? first.head : start.base;
    let seen = await transport.changeHandover(target, { base, ...(start.branch ? { branch: start.branch } : {}) });
    if (!seen.ok) { if (LATER.has(seen.reason)) return { later: seen.reason }; throw new Refused(unread(seen.reason)); }
    const { repository: now } = seen;
    if (now.root !== start.root || now.commonDir !== start.commonDir) throw new Refused("目录里换成了另一个仓库，和开工时的不是同一个");
    let branch = start.branch ?? now.branch;
    // 照主人说的另开了分支：那边对得上号，就认那边的。
    if (now.branch !== branch && now.head && lacks(receipt.said, seen).length) {
      const there = await transport.changeHandover(target, { base, tip: now.head });
      if (there.ok && !lacks(receipt.said, there).length) { seen = there; ({ branch } = now); }
    }
    const candidate = handedOver({ start, seen, said: receipt.said, branch });
    if (request.shipOnly && request.dispatch && (seen.commits.length || candidate.leftovers?.length))
      return { candidate, start, reason: "只允许交付已有版本，但目录里出现了新改动，需核实实际交付内容" };
    if (!request.dispatch) candidate.outbound = await checkEditedRemote(transport, target, candidate, start, attempt.profile_json);
    else if (!direct(request) && start.remoteKey && candidate.commits?.length) {
      const remote = await transport.changeRemote?.(target, candidate, start.remoteKey).catch(() => undefined);
      if (!remote || remote.key !== start.remoteKey || start.remoteAddress && remote.address !== start.remoteAddress) candidate.outbound = "unknown";
      else {
        candidate.outbound = await checkRemoteCommits(transport, target, candidate, start, remote.head, branch === start.branch ? start.remoteBefore : undefined);
        if (remote.head && remote.head !== start.head && remote.head !== candidate.head && candidate.outbound !== "changed")
          candidate.otherRemoteHead = remote.head;
      }
    }
    return { candidate, start, reason: stopped(request.limit, receipt, candidate, start) };
  }

  /** 验完再看一眼：提交还在不在，要往外发的远端让不让发。started 是开工时远端在哪。 */
  async after(row: ChangeRow, request: Request, candidate: Candidate, started?: string | null): Promise<Next> {
    const { transport } = this, { target, limit } = request, ships = limit === "push" || limit === "deploy", { head, branch, commits } = candidate;
    if (exacting(request)) {
      if (factsKey(await this.exact(row, request)) !== factsKey(candidate)) throw new Refused("核对时待交付版本已经变了，旧验收不能沿用");
      return { phase: "delivered", then: "改动留在这台，没提交也没推" };
    }
    if (head && branch && (ships || commits?.length)) {
      const seen = await transport.changeHandover(target, { tip: head, branch });
      if (seen.ok && seen.on === false) throw new Refused(gone(candidate, head));
    }
    if (!ships) return { phase: "delivered", then: candidate.outbound === "unknown" ? "远端未核实" : "没推" };
    const held = (why: string): Next => ({ phase: "blocked", then: `没推：${why}` });
    if (!candidate.hasRemote) return held("这个仓库没有远端，没处推");
    if (!commits?.length && !request.shipOnly && (candidate.missing?.length || candidate.leftovers?.length)) return held(candidate.missing?.length ? "先弄清它提交到哪去了" : "没提交就没有可推的");
    const wait = limit === "deploy" ? "还没推，也没上线，等主人点头" : "还没推，等主人点头";
    const found = await transport.changePreflight?.(target, candidate).catch(() => undefined);
    if (!found) return branch === originalFacts(this.core.store, row)?.branch ? { phase: "ready", then: `${wait}。远端这会儿查不到，点的时候再核对` } : held(`提交在 ${branchName(branch)} 上，这个分支还没登记推到哪`);
    const { ref, trigger } = found.profile;
    if (limit === "push" && head && await already(head, found, fields => transport.changeHandover(target, fields))) return { phase: "delivered", then: "远端已经是这一版，不用再推" };
    if (found.remoteBefore === head) {
      if (trigger === "manual") return { phase: "ready", then: "远端已经是这一版，还没上线，等主人点头", only: "deploy" };
      return { phase: "blocked", then: `远端已经是这一版，没有新的要推。${trigger === "auto" ? "这个项目推上去才会上线，这次没触发，线上是哪版没查" : "这个项目没登记怎么上线，没上线"}` };
    }
    const why = pushTrouble(ref, found, started);
    return why ? held(why) : { phase: "ready", then: wait };
  }
}
