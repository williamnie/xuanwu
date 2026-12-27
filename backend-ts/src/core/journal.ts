import type { ImageContent } from "@earendil-works/pi-ai";
import type { Clock } from "./clock.ts";
import type { Row, Store } from "./db.ts";
import type { Pending } from "./gateRows.ts";
import type { Log } from "./package.ts";
import { chinese, fixed, type Translate, writeReceipt } from "./words.ts";

export type Outcome = "done" | "failed" | "unclear" | "running";
/** silent：结果会另外来，这张回执不用再说，例如活开工了。 */
export interface Receipt { ok: boolean; text: string; silent?: boolean; /** 只有看的动作能带图回来。 */ images?: ImageContent[]; /** 还没做完，转成这样一个活接着做。 */ going?: { kind: string; task: string; args: Record<string, unknown> } }

/** 流水：只增不改。动作的结果、额度用了多少，都从这里现算，不另外记数。 */
export class Journal {
  constructor(private readonly store: Store, private readonly clock: Clock) {}

  add(kind: string, values: { turn?: number; action?: number; grantRoot?: number; amount?: number; status?: string; text?: string } = {}): number {
    return this.store.insert("journal", {
      at: this.clock.now(), kind, turn: values.turn, action: values.action, grant_root: values.grantRoot,
      amount: values.amount, status: values.status, text: values.text ?? "",
    });
  }

  /** 未定价的记录照算 token，金额留空。旧记录没有来源和美元数。 */
  usage(since: number) {
    return this.store.get<{ tokens: number; usd: number | null; main: number | null; code: number | null; unpriced: number }>(`
      select coalesce(sum(amount),0) tokens, sum(usd) usd, sum(usd) filter(where source='main') main,
        sum(usd) filter(where source='code') code, count(*) - count(usd) unpriced
      from (select amount, json_extract(text,'$.source') source, json_extract(text,'$.usd') usd
        from journal where kind='usage' and at>=?)`, since)!;
  }

  /** 给包用的记事本：写明是哪个回合、哪个动作、哪个活引起的。 */
  log(from: { turn?: number; action?: number; job?: string }): Log {
    return (kind, status, detail) => { this.add(kind, { turn: from.turn, action: from.action, status, text: JSON.stringify(from.job ? { ...detail, job: from.job } : detail) }); };
  }

  /** 下一个回合的编号。 */
  newTurn(cause: string): number {
    const turn = (this.store.get<{ n: number | null }>("select max(turn) n from journal")?.n ?? 0) + 1;
    this.add("turn", { turn, text: cause });
    return turn;
  }

  /** 做成了的，不会被迟到的失败盖掉。 */
  outcome(action: number): Outcome | undefined {
    const rows = this.store.all<{ kind: string; status: string | null }>("select kind, status from journal where action=? and kind in ('start','receipt','unclear') order by id", action);
    if (!rows.some(row => row.kind === "start")) return undefined;
    if (rows.some(row => row.kind === "receipt" && row.status === "done")) return "done";
    const last = rows.at(-1)!;
    return last.kind === "receipt" ? "failed" : last.kind === "unclear" ? "unclear" : "running";
  }

  /** 给人展示时用写入记录里的路径，不拆回执原文。模型和重试仍读原始回执。 */
  ownerReceipt({ id, action }: Pick<Pending, "id" | "action">, text: string, t: Translate): string {
    if (t !== chinese && (action === "write_file" || action === "edit_file")) {
      const written = this.store.get("select text from journal where action=? and kind='file' and status='written' order by id desc limit 1", id);
      if (written) {
        const { file, original } = JSON.parse(written.text);
        if (file && writeReceipt(chinese, file, original) === text) return writeReceipt(t, file, original);
      }
    }
    return fixed(t, text);
  }

  /** 最近一张回执写了什么。 */
  receiptOf(action: number): string { return this.store.get<{ text: string }>("select text from journal where action=? and kind='receipt' order by id desc limit 1", action)?.text ?? ""; }

  receipt(action: number, turn: number | undefined, receipt: Receipt): void {
    this.add("receipt", { action, turn, status: receipt.ok ? "done" : "failed", text: receipt.text });
  }

  /** 每个开始过的动作，连同最新结果。 */
  actions(since: number): Array<Row & { outcome: Outcome }> {
    return this.store.all(`select j.at started, j.turn, g.*, (select text from journal r where r.action=g.id and r.kind='receipt' order by (status='done') desc, id desc limit 1) receipt
      from journal j join grants g on g.id=j.action where j.kind='start' and j.at>=? order by j.id`, since)
      .map(row => ({ ...row, outcome: this.outcome(row.id)! }));
  }
}
