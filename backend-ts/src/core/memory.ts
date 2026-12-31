import type { Clock } from "./clock.ts";
import { DAY } from "./clock.ts";
import type { Store } from "./db.ts";
import { saveBasis, type MemoryBasis } from "./knowledge/provenance.ts";
import habitsDraft from "./habits.md" with { type: "text" };
import { Refused } from "./turn.ts";

export interface Remembered { id: number; kind: "owner" | "fact"; text: string; source: string; at: number }
/** 关于主人的那页一直放在眼前，要短。 */
const PAGE = 40;
/** 主人删掉的，先提醒 agent 别从还没换掉的对话里又记回来，过后彻底清掉。 */
const GONE_FOR = 2 * DAY;

/** 记忆：关于主人的一小页、要用时再搜的事实、习惯页。主人随时能看、能改、能删。 */
export class Memory {
  constructor(private readonly store: Store, private readonly clock: Clock) {}

  list(kind: "owner" | "fact", limit = 500): Remembered[] {
    return this.store.all("select * from memory where kind=? order by id desc limit ?", kind, limit) as never;
  }
  save(kind: "owner" | "fact", text: string, source: string, replace: number[] = [], basis?: MemoryBasis): number {
    for (const id of replace) this.row(id);
    if (kind === "owner" && this.list(kind).filter(row => !replace.includes(row.id)).length >= PAGE) throw new Refused(`关于主人的那页满了（${PAGE} 条），先把相近的合成一条，或者记成 fact`);
    return this.store.tx(() => {
      const at = this.clock.now();
      for (const id of replace) this.store.run("delete from memory where id=?", id);
      const id = this.store.insert("memory", { kind, text: text.trim(), source, at });
      if (basis || replace.length) saveBasis(this.store, id, at, basis ?? { category: "inference" }, replace);
      return id;
    });
  }
  edit(ref: string, text: string): void {
    this.store.tx(() => {
      const at = this.clock.now(), id = this.row(idOf(ref)).id;
      this.store.run("update memory set text=?, source=?, at=? where id=?", text.trim(), "主人改的", at, id);
      saveBasis(this.store, id, at, { category: "preference" });
    });
  }
  drop(ref: string, byOwner: boolean): string {
    const row = this.row(idOf(ref));
    this.store.tx(() => {
      if (byOwner) this.store.run("update memory set kind='gone', at=? where id=?", this.clock.now(), row.id);
      else this.store.run("delete from memory where id=?", row.id);
      this.store.run("delete from memory_basis where memory_id=?", row.id);
    });
    return row.text;
  }
  /** 主人刚删掉的。 */
  gone(): string[] {
    this.store.run("delete from memory where kind='gone' and at<?", this.clock.now() - GONE_FOR);
    return this.store.all<{ text: string }>("select text from memory where kind='gone' order by id").map(row => row.text);
  }
  private row(id: number): Remembered {
    const row = this.store.get("select * from memory where id=? and kind in ('owner','fact')", id);
    if (!row) throw new Refused(`没有 M${id} 这条记忆`);
    return row as never;
  }

  /** 主人改过的习惯页存在库里，没改过就用初稿。 */
  habits(): string { return this.page("habits") ?? habitsDraft; }
  setHabits(text: string): void { this.setPage("habits", text); }
  /** “什么该叫我”那一页，分拣和 agent 看的是同一份。 */
  care(): string { return this.page("care") ?? ""; }
  setCare(text: string): void { this.setPage("care", text); }
  private page(kind: string): string | undefined { return this.store.get<{ text: string }>("select text from memory where kind=? order by id desc", kind)?.text; }
  private setPage(kind: string, text: string): void {
    this.store.run("delete from memory where kind=?", kind);
    this.store.insert("memory", { kind, text: text.trim(), source: "主人改的", at: this.clock.now() });
  }
}

export function idOf(ref: string): number {
  const match = /^\s*M\s*(\d+)\s*$/i.exec(ref);
  if (!match) throw new Refused("记忆的编号要写成 M3 这样");
  return Number(match[1]);
}
