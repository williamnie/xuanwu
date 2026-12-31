import type { Clock } from "./clock.ts";
import type { Store } from "./db.ts";
import type { Pending } from "./gateRows.ts";
import type { Inbox } from "./inbox.ts";
import type { Journal, Receipt } from "./journal.ts";
import type { Action } from "./package.ts";
import type { Turn } from "./turn.ts";
import type { Translate } from "./words.ts";

export type ReallyAsked = (input: { said: string; before: string; action: string; at: number }) => Promise<boolean>;
export interface GateDeps {
  recoveryAllows?(row: Pending): boolean;
  store: Store; clock: Clock; inbox: Inbox; journal: Journal;
  actions: Map<string, Action>;
  translate?(): Translate;
  simulated?: boolean;
  currentTurn(): Turn | undefined;
  /** 把倒计时或卡片摆到主人眼前；摆不出来返回 false，那就不开始数。 */
  show(item: Pending): boolean;
  /** 程序直接告诉主人的一行，不经过模型。 */
  announce(text: string): void;
  dead(): boolean;
  /** 没做完的转成一个活接着做，返回给 agent 看的回执。 */
  carryOn(receipt: Receipt, from: { todo?: number; byOwner: boolean; turn?: number; job?: string; signal?: AbortSignal }): Receipt | Promise<Receipt>;
  /** 动手前核对那句话。不给就不核对。 */
  reallyAsked?: ReallyAsked;
  changed(): void;
}
