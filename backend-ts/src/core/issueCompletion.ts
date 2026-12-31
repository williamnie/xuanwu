import type { Core } from "./core.ts";
import type { Package } from "./package.ts";
import { MINUTE } from "./clock.ts";
import { Refused, type Turn } from "./turn.ts";
import { ownerCompletion } from "./ownerCompletion.ts";
import type { Issue } from "./packages/issues/book.ts";
import { pendingWork, readers, sameHandoff, verifyWork, type Readers, type PendingWork, type Proof } from "./packages/delivery/finishedWork.ts";
import type { ChangeRow } from "./packages/delivery/changeRow.ts";

export interface Conclusion { issue: Issue; note: string; by: "主人" | "程序"; version?: number }
const label = (ids: number[]) => ids.map(id => "#" + id).join("、");
const stale = () => new Refused("看板有变化，请重新核对。");

/** 结单不走排队、补做、发布或模型工具。两边在同一段同步操作中核对版本，保留原始执行证据。 */
export class IssueCompletion {
  private readonly abort = new AbortController();
  private next = 0;
  private active?: Promise<void>;
  constructor(private readonly core: Core, private readonly io: Readers = readers) {}

  private board() { return this.core.packages.find(pack => pack.id === "issues" && pack.concludeIssues); }

  private record(pack: Package, list: Conclusion[]) {
    const { core } = this;
    if (core.dead || pack !== this.board() || !pack.concludeIssues) throw stale();
    core.store.tx(() => {
      for (const item of list) {
        const { issue, note, by } = item;
        if (issue.job && core.jobs.state(Number(issue.job.slice(1)))?.state === "running") throw stale();
        if (!issue.deliveryId) continue;
        const row = core.store.get<ChangeRow>("select * from deliveries where delivery_id=? and kind='change'", issue.deliveryId);
        if (!row || "J" + row.job_id !== issue.job || row.version !== issue.deliveryVersion ||
            !["blocked", "failed", "stopped"].includes(row.phase) || core.effects?.activeFor(row.delivery_id).length)
          throw new Refused(`#${issue.id} 的执行或交付还没核清。`);
        const now = core.clock.now(), phase = by === "主人" ? "manual" : "delivered";
        const verdict = JSON.parse(row.outcome_json ?? '{"items":[]}');
        const updated = core.store.run(`update deliveries set phase=?,reason=?,outcome_json=?,version=version+1,updated_at=?
          where delivery_id=? and version=? and attempt_id=? and phase=?`, phase, note,
          JSON.stringify({ ...verdict, conclusion: { by, note, at: now } }), now, row.delivery_id, row.version, row.attempt_id, row.phase);
        if (updated !== 1) throw stale();
        item.version = row.version + 1;
      }
      for (const { issue, note } of list) core.journal.add("mark", { text: `Issue #${issue.id} 结单：${note}` });
      pack.concludeIssues!(list);
      for (const { issue, note } of list) core.requester.concluded(issue.job, issue.id, note);
    });
    core.changed();
    queueMicrotask(() => core.loop.kick());
  }

  /** 仅主人当轮的明确原话可走这里，模型填写的 note 永远不能代替确认。 */
  owner(turn: Turn): string | undefined {
    const ids = ownerCompletion(turn), pack = this.board();
    if (!ids || !pack) return;
    const list: Conclusion[] = [];
    for (const id of ids) {
      const issue = pack.reportIssue?.(id);
      if (!issue) return `找不到 #${id}，这次没有改动看板。`;
      if (issue.status === "done") continue;
      if (issue.status !== "needs_user" && issue.status !== "triage")
        return `#${id} 正在处理或已取消，这次没有改动看板。`;
      list.push({ issue, by: "主人", note: "主人确认已完成。此处记录人工结论，未另行验收。" });
    }
    if (!list.length) return `${label(ids)} 已经是完成状态。`;
    try { this.record(pack, list); }
    catch (error) { return (error instanceof Refused ? error.message : "没能保存完成记录。") + "这次没有改动看板。"; }
    turn.did.push(`按主人确认结单 ${label(list.map(one => one.issue.id))}`);
    return `${label(ids)} 已标记完成，保留了原执行记录，没有重新执行。`;
  }

  tick(now: number) {
    if (now < this.next || this.core.options.simulated || !this.core.options.changes) return;
    this.next = now + MINUTE;
    void this.scan().catch(() => { /* 暂时读不到就留到下次，不能阻塞值班。 */ });
  }
  close() { this.abort.abort(); }
  scan() {
    return this.active ??= this.check().finally(() => { this.active = undefined; });
  }

  private async check() {
    const pack = this.board(), { core } = this;
    if (!pack || !core.changes || core.dead || this.abort.signal.aborted) return;
    const pending: PendingWork[] = [];
    for (const card of pack.subjectIssues?.() ?? []) {
      if (card.status !== "needs_user" || !card.deliveryId) continue;
      const issue = pack.reportIssue?.(card.id);
      const row = issue && pendingWork(core, issue);
      if (row) pending.push(row);
    }
    const found: Array<{ work: PendingWork; proof: Proof }> = [];
    for (const work of pending) {
      if (core.dead || this.abort.signal.aborted) return;
      const proof = await verifyWork(core, work, this.io, this.abort.signal).catch(() => undefined);
      if (proof) found.push({ work, proof });
    }
    for (const { work, proof } of found) {
      if (core.dead || this.abort.signal.aborted) return;
      const evidence = proof.summary + " 提交 " + proof.sha + (proof.url ? "\n" + proof.url : "");
      const list: Conclusion[] = [{ issue: work.issue, note: evidence, by: "程序" }];
      const prior = pending.filter(other => !found.some(hit => hit.work === other) && sameHandoff(other, work, proof));
      if (prior.length === 1 && found.filter(hit => sameHandoff(prior[0], hit.work, hit.proof)).length === 1)
        list.push({ issue: prior[0].issue, note: `后续由 #${work.issue.id} 接手完成。${evidence}`, by: "程序" });
      try { this.record(pack, list); }
      catch (error) { if (!(error instanceof Refused)) throw error; }
    }
  }
}
