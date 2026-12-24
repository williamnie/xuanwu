import type { TObject } from "typebox";
import type { Receipt } from "./journal.ts";
import type { Letter } from "./inbox.ts";

/** 看、改、发、撤不回。 */
export type Level = "look" | "change" | "send" | "irreversible";

export interface Action<A = any> {
  name: string;
  level: Level;
  description: string;
  params: TObject;
  /** 只有主人刚说的才直接做，例如给主人的 AI 会话带话。 */
  ownerNowOnly?: boolean;
  /** 卡片和倒计时上给主人看的几行。 */
  preview(args: A): string;
  /** 要送到别人眼前的文字，关口拿它比是不是主人的原文、主人看没看过。 */
  words?(args: A): string;
  /** 花多少钱，长期授权的额度按它算。 */
  amount?(args: A): number;
  /** 密钥在这里面，agent 拿不到。抛错表示不知道做成了没有；确定没做成就返回 ok: false。 */
  run(args: A, id: string): Promise<Receipt>;
  /** 断电后用来查结果。 */
  check?(id: string): Promise<"done" | "not_done" | "unknown">;
}

/** 接一个新系统，写一个包就行。收到的信由包核实账号、会话和时间，但不能自称主人。 */
export interface Package {
  id: string;
  receive?(deliver: (letter: Letter & { who: "other" | "ai" | "feed" }) => void): () => void;
  actions: Action[];
}
