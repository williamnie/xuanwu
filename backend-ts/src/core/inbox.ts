import type { Row, Store } from "./db.ts";
import type { Attached } from "./attachments.ts";
import type { Clock } from "./clock.ts";
import type { WatchRecord } from "./followup/watchTypes.ts";

export type Who = "owner" | "other" | "ai" | "self" | "result" | "feed";
export const issueReview = (mail: Mail) => mail.who === "self" && mail.channel === "看板" && mail.key?.startsWith("issue-report:");
export const requestReview = (mail: Mail) => !!issueReview(mail) && /^issue-report:\d+:request-/.test(mail.key ?? "");
export interface Letter {
  who: Who; name: string; channel: string; body: string;
  saidAt?: number; note?: string; todo?: number; followsUp?: boolean; key?: string; files?: Attached[];
  /** 系统送来的，但里面是人说的话，例如主人自己在钉钉里跟别人说的。要过分拣。 */
  spoken?: boolean;
  /** 插件已经识别出的广告和自动通知，直接留底，不叫醒。 */
  keep?: string;
  /** 插件名加稳定账号。只有名字时留空，不参与长期授权。 */
  sender?: string;
  /** 由已认证的主人入口填入，只有来信本身被核过的设备才有。 */
  ownerDevice?: string;
  /** 插件从原始消息提取的引用，独立于普通收件箱的正文和分拣。 */
  observed?: WatchRecord[];
  sourceRefs?: readonly import("./matters/contracts.ts").Evidence[];
}
export interface Mail extends Row {
  id: number; who: Who; name: string; channel: string; body: string; note: string | null;
  said_at: number; received_at: number; todo: number | null; follows_up: number; tries: number; key: string | null; files: string;
  sender?: string | null;
  owner_device?: string | null;
  /** 分拣送去了哪：wake | report | reported（汇报过了）| keep；没过分拣的是空的。 */
  route?: string | null; why?: string | null;
}

/** 信箱：谁、从哪来、几点说的，都由程序标。办完才划掉，没办完的重启后接着办。 */
export class Inbox {
  constructor(private readonly store: Store, private readonly clock: Clock) {}

  /** 收一封信。同一个编号的只收一次，重复的返回 undefined。 */
  put(letter: Letter, sorting = false): number | undefined {
    if (letter.key && this.store.get("select 1 from inbox where key=?", letter.key)) return undefined;
    const now = this.clock.now();
    return this.store.insert("inbox", {
      who: letter.who, sender: letter.sender, owner_device: letter.who === "owner" ? letter.ownerDevice : undefined, name: letter.name, channel: letter.channel, body: letter.body, note: letter.note,
      said_at: letter.saidAt ?? now, received_at: now, todo: letter.todo, follows_up: letter.followsUp ? 1 : 0, key: letter.key, files: JSON.stringify(letter.files ?? []), state: letter.keep ? "done" : sorting ? "sorting" : "new",
      ...(letter.keep ? { route: "keep", why: letter.keep } : {}),
    });
  }

  /** 下一批要办的。主人的话先办，不和别人的混；同一个对话连着来的合成一批；其余一次一封。 */
  next(ownerOnly = false): Mail[] {
    const waiting = this.store.all<Mail>("select * from inbox where state='new' order by id");
    const first = waiting.find(mail => mail.who === "owner") ?? (ownerOnly ? undefined : waiting[0]);
    if (!first) return [];
    // 同时到点的看板复查只叫醒一次，哪些一起说由主脑决定。
    if (issueReview(first)) {
      // 各有原请求人的单独判断，不能把两个人的回复绑在同一张确认卡上。
      return requestReview(first) ? [first] : waiting.filter(mail => issueReview(mail) && !requestReview(mail));
    }
    if (first.who !== "owner" && first.who !== "other" && first.who !== "ai") return [first];
    return waiting.filter(mail => mail.who === first.who && mail.name === first.name && mail.channel === first.channel && mail.sender === first.sender);
  }

  take(ids: number[]): void { this.mark(ids, "state='taken', tries=tries+1"); }
  /** 模型真正看到了。 */
  read(ids: number[]): void { if (ids.length) this.store.run(`update inbox set read_at=? where read_at is null and id in (${ids.join(",")})`, this.clock.now()); }
  putBack(ids: number[]): void { this.mark(ids, "state='new'"); }
  done(ids: number[]): void { if (ids.length) this.store.run(`update inbox set state='done', done_at=? where id in (${ids.join(",")})`, this.clock.now()); }
  /** 重启后，办到一半的都放回去。 */
  recover(): void { this.store.run("update inbox set state='new' where state='taken'"); }

  ownerUnread(): boolean { return !!this.store.get("select 1 from inbox where who='owner' and state!='done' and read_at is null"); }
  unfinished(): number { return this.store.get<{ n: number }>("select count(*) n from inbox where state not in ('done','scheduled','oversize')")!.n; }
  words(ids: number[]): string { return ids.length ? this.store.all<Mail>(`select body from inbox where id in (${ids.join(",")}) order by id`).map(mail => mail.body).join("\n") : ""; }
  private mark(ids: number[], set: string): void { if (ids.length) this.store.run(`update inbox set ${set} where state!='done' and id in (${ids.join(",")})`); }
}
