import type { PushHealth, PushResult } from "../../app/fcm.ts";
import { MINUTE } from "../clock.ts";
import type { Core } from "../core.ts";
import { subjectProjection } from "../subjects.ts";
import type { Device, Devices } from "./devices.ts";

/** 把一声提醒送到手机。真的走 Firebase，测试用假的。 */
export interface Sender { readonly health: PushHealth; send(token: string, cardId: string, count: number, group: string, line?: string): Promise<PushResult> }
export interface PushSettings { sender: Sender; /** 等多久再看，让几件一起来的合成一条。 */ settle?: number; /** 两条之间至少隔多久。 */ gap?: number }

/**
 * 手机锁着时提醒一声。这一声要经过 Google，所以只说有几件事，不带正文；打开 App 才看得到内容。
 * 手机上正开着的不提。主人在电脑前时也不提：话他已经看见了；卡片没处理的，等他走开再提。
 */
export class Pusher {
  private soon?: Timer;
  private readonly every?: Timer;
  private busy = false;
  /** 每台下一次最早什么时候能发，连着没发成几次。 */
  private readonly wait = new Map<string, { until: number; failed: number }>();

  constructor(private readonly o: { core: Core; devices: Devices; settings?: PushSettings; /** 主人在电脑前。tap 是有卡要点，网页上点不了的话，光开着网页不算。 */ here(tap: boolean): boolean; /** 网页上等着点的。 */ asks(): string[]; /** 插件摆出来的。同一个会话又停下来，算新的一件。 */ plugged(): Array<{ id: string; at: string }>; online(device: Device): boolean }) {
    // 走开了、租约过了都没有动静来叫，所以自己隔一阵看一次。
    if (o.settings) this.every = setInterval(() => this.check(), Math.min(15_000, this.gap));
  }
  private get gap(): number { return this.o.settings?.gap ?? MINUTE; }
  close(): void { clearInterval(this.every); clearTimeout(this.soon); }

  /** 可能有新事了，稍等一下再看。 */
  check(): void {
    if (!this.o.settings || this.soon) return;
    this.soon = setTimeout(() => { this.soon = undefined; void this.look(this.o.settings!.sender); }, this.o.settings.settle ?? 2000);
  }

  private async look(sender: Sender): Promise<void> {
    if (this.busy || this.o.core.dead) return;
    this.busy = true;
    try { for (const device of this.o.devices.all()) if (device.push) await this.tell(sender, device, device.push); }
    finally { this.busy = false; }
  }

  private async tell(sender: Sender, device: Device, mine: NonNullable<Device["push"]>): Promise<void> {
    const { core, devices } = this.o;
    const said = core.store.get<{ at: number | null }>("select max(at) at from conversation where held=0 and how!='owner'")?.at ?? 0;
    // 稍后与取回共用信息流的可见性。去重认决定版本，点通知仍用原卡号。
    const { snapshot, hiddenCards } = subjectProjection(core);
    const versions = new Map(snapshot.rows.flatMap(row => row.pending.flatMap(one => one.cardId ? [[one.cardId, one.version] as const] : [])));
    const open = core.gate.open();
    const cards = open.filter(row => row.state === "card").map(row => `A${row.id}`).concat(this.o.asks());
    // 倒计时没露面就一直不数，得叫他来看一眼。
    const items = [
      ...cards.map(id => ({ id, key: versions.has(id) ? `${id}@${versions.get(id)}` : id, tap: true })),
      ...open.filter(row => row.state === "counting" && !row.held && !row.shown_at).map(row => ({ id: `A${row.id}`, key: `A${row.id}`, tap: false })),
      ...this.o.plugged().map(({ id, at }) => ({ id, key: `${id}@${versions.get(id) ?? at}`, tap: false })),
    ].filter(one => !hiddenCards.has(one.id));
    const waiting = items.map(one => one.key);
    const online = this.o.online(device);
    const news = said > mine.at;
    const fresh = items.filter(one => !mine.told.includes(one.key));
    if (!news && !fresh.length) return;
    if (online || this.o.here(fresh.some(one => one.tap))) { if (online || news) devices.setPush(device.id, { ...mine, at: Math.max(mine.at, said), told: online ? waiting : mine.told }); return; }
    const slot = this.wait.get(device.id) ?? { until: 0, failed: 0 };
    if (Date.now() < slot.until) return;
    const line = fresh.length ? core.t("有 {0} 件等你", waiting.length) : core.t("玄武有话跟你说");
    const result = await sender.send(mine.token, fresh.find(one => one.tap)?.id ?? fresh.find(one => one.id !== one.key)?.id ?? "chat", Math.max(1, waiting.length), "xuanwu", line);
    if (core.dead) return;
    const now = devices.all().find(one => one.id === device.id)?.push;
    const same = now?.token === mine.token;
    if (result === "OK" && same) devices.setPush(device.id, { ...mine, at: Math.max(mine.at, said), told: waiting });
    // 手机上卸载了，或者这个地址已经作废。
    if ((result === "UNREGISTERED" || result === "INVALID_ARGUMENT") && same) devices.setPush(device.id);
    const failed = result === "OK" ? 0 : slot.failed + 1;
    this.wait.set(device.id, { failed, until: Date.now() + this.gap * 2 ** Math.min(Math.max(failed - 1, 0), 5) });
    if (failed <= 1) core.journal.add("push", { status: result === "OK" ? "done" : "failed", text: `${result === "OK" ? "提醒了" : "没提醒成"}${device.name}：${line}${result === "OK" ? "" : `（${result}）`}` });
  }
}
