import type { Core } from "./core.ts";
import type { Package } from "./package.ts";
import { MINUTE } from "./clock.ts";
import { Refused, type Turn } from "./turn.ts";
import { ownerCompletion } from "./ownerCompletion.ts";
import type { Issue } from "./packages/issues/book.ts";
import { pendingWork, readers, sameHandoff, verifyWork, type Readers, type PendingWork, type Proof } from "./packages/delivery/finishedWork.ts";
import { requestOf, type ChangeRow } from "./packages/delivery/changeRow.ts";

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
    const told = core.store.tx(() => {
      const todos = new Map<number, Conclusion[]>();
      const link = (item: Conclusion, id: number | null | undefined) => {
        if (id && core.store.get("select 1 from todos where id=? and state='open' and who='agent' and watch_mode is null and session_task is null", id))
          todos.set(id, [...todos.get(id) ?? [], item]);
      };
      for (const item of list) {
        const { issue, note, by } = item;
        if (issue.job && core.jobs.state(Number(issue.job.slice(1)))?.state === "running") throw stale();
        if (!issue.deliveryId) { link(item, issue.todo); continue; }
        const row = core.store.get<ChangeRow>("select * from deliveries where delivery_id=? and kind='change'", issue.deliveryId);
        if (!row || "J" + row.job_id !== issue.job || row.version !== issue.deliveryVersion ||
            !["blocked", "failed", "stopped", "accepted"].includes(row.phase) || core.effects?.activeFor(row.delivery_id).length)
          throw new Refused(`#${issue.id} 的执行或交付还没核清。`);
        const now = core.clock.now(), phase = by === "主人" ? "manual" : "delivered";
        const verdict = JSON.parse(row.outcome_json ?? '{"items":[]}');
        const updated = core.store.run(`update deliveries set phase=?,reason=?,outcome_json=?,version=version+1,updated_at=?
          where delivery_id=? and version=? and attempt_id=? and phase=?`, phase, note,
          JSON.stringify({ ...verdict, conclusion: { by, note, at: now } }), now, row.delivery_id, row.version, row.attempt_id, row.phase);
        if (updated !== 1) throw stale();
        item.version = row.version + 1;
        link(item, requestOf(row).from.todo ?? issue.todo);
      }
      for (const { issue, note } of list) core.journal.add("mark", { text: `Issue #${issue.id} 结单：${note}` });
      // 同一待办的结单信也带回原请求；没有待办可收信时才另发看板复查。
      const linked = new Set([...todos.values()].flat());
      for (const [todo, items] of todos) this.tell(todo, items);
      let sent = todos.size > 0;
      for (const item of list) {
        if (!linked.has(item) && core.requester.concluded(item.issue.job, item.issue.id, item.note)) sent = true;
      }
      pack.concludeIssues!(list); // 看板是另一个库，放最后：前面有一步没成，两边都不动
      return sent;
    });
    core.changed();
    // 这时主人那句话还没划掉，等手上这段办完再叫醒，免得又办一遍。
    if (told) queueMicrotask(() => core.loop.kick());
  }

  /** 一件待办里可能还有别的事，程序不替玄武收尾，只把结果送到。不标成主人交代的后续，免得凭它再改东西、再派活。 */
  private tell(todo: number, items: Conclusion[]) {
    const refs = label(items.map(one => one.issue.id)), owner = items.every(one => one.by === "主人");
    this.core.inbox.put({ who: "result", name: `Issue ${refs}`, channel: "看板", todo,
      key: `issue-concluded:${todo}:${items.map(({ issue, version }) => `${issue.id}.${issue.rev}.${version ?? issue.updated}`).join(",")}`,
      body: `${items.map(({ issue, note }) => `#${issue.id} ${issue.title} 已结单：${note}`).join("\n")}\n这些属于 T${todo}。都办完了就用 save_todo 结掉，还有剩下的就写好下一步。结了的不要重派。`,
      ...(owner ? { note: "主人自己说的完成，回执已经给他看过，没有新的话就不用再说" } : {}) });
  }

  /** 是不是程序自己就能办的结单。只看原话，不查也不改。 */
  handles(turn: Turn): boolean { return !!this.board() && !!ownerCompletion(turn); }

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
      const accepted = issue.job && this.core.changes?.forJob(Number(issue.job.slice(1)))?.phase === "accepted";
      list.push({ issue, by: "主人", note: accepted ? "技术验收通过，主人确认放行。" : "主人确认已完成。此处记录人工结论，未另行验收。" });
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
