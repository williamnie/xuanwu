import { MINUTE } from "../clock.ts";
import { Refused } from "../turn.ts";

/** 等多久没人点就算了。 */
const LIFE = 10 * MINUTE, MOST = 5;
/** 一件要主人在桌宠或手机上点头的事。 */
export interface Ask { ref: string; text: string; at: number }
/** 还没有能点的设备，要终端里拿的一次性码。 */
export class NeedsCode extends Error {}

/**
 * 网页上放权的事，在这里等主人到桌宠或手机上点。
 * 玄武能用主人的 Chrome，网页上的按钮它也按得到，所以网页自己说了不算。
 */
export class Asks {
  private readonly list = new Map<string, Omit<Ask, "text"> & { text(): string; end(problem?: string): void }>();
  private count = 0;
  constructor(private readonly o: { now(): number; changed(): void }) {}

  all(): Ask[] { return [...this.list.values()].map(({ ref, text, at }) => ({ ref, text: text(), at })); }

  /** 点了同意才往下走，别的都抛 Refused。网页关掉就收走。 */
  async wait(text: () => string, signal: AbortSignal): Promise<void> {
    if (this.list.size >= MOST) throw new Refused("已经有好几件等着点了，先去桌宠或手机上点掉");
    if (signal.aborted) throw new Refused("网页关了，没有改");
    const ref = `W${++this.count}`;
    try {
      await new Promise<void>((yes, no) => {
        const end = (problem?: string) => { clearTimeout(timer); signal.removeEventListener("abort", gone); if (problem) no(new Refused(problem)); else yes(); };
        const gone = () => end("网页关了，没有改");
        const timer = setTimeout(() => end("十分钟没有点，没有改"), LIFE);
        signal.addEventListener("abort", gone, { once: true });
        this.list.set(ref, { ref, text, at: this.o.now(), end });
        this.o.changed();
      });
    } finally { this.list.delete(ref); this.o.changed(); }
  }

  answer(ref: string, ok: boolean): boolean {
    const one = this.list.get(ref);
    one?.end(ok ? undefined : "点了不做，没有改");
    return !!one;
  }
  close(): void { for (const one of [...this.list.values()]) one.end("玄武要关了，没有改"); }
}
