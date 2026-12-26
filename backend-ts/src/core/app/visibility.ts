import type { Cause, Pending } from "../gateRows.ts";

// 只保存已经存在的卡的回报。配对名可复用，手机亲手点的倒数只认配对 ID 和当前这一轮。
export class Visibility {
  private readonly seen = new Map<string, Set<string>>();
  constructor(private readonly row: (id: number) => Pending | undefined, private readonly skew: () => number) {}

  report(ref: string, name: string, deviceId?: string, version?: string): void {
    const match = /^[AG]([1-9]\d*)$/.exec(ref);
    const row = match && this.row(Number(match[1]));
    if (!row || row.shown_at || !["counting", "card", "waiting"].includes(row.state)) return;
    const cause = JSON.parse(row.cause) as Cause;
    if (cause.deviceId) {
      if (row.held || cause.deviceId !== deviceId) return;
      const current = new Date((cause.releasedAt ?? row.created_at) - this.skew()).toISOString();
      if ((version !== undefined || cause.releasedAt !== undefined) && version !== current) return;
    }
    const key = cause.deviceId ? `${cause.deviceId}:${cause.releasedAt ?? row.created_at}` : name;
    this.seen.set(ref, (this.seen.get(ref) ?? new Set()).add(key));
  }

  take(item: Pending, spokeIn: () => string | undefined): boolean {
    const ref = `${item.kind === "standing" ? "G" : "A"}${item.id}`;
    const reports = this.seen.get(ref);
    if (!reports) return false;
    this.seen.delete(ref);
    const { deviceId, hand, releasedAt } = JSON.parse(item.cause) as Cause;
    if (deviceId) return !item.held && reports.has(`${deviceId}:${releasedAt ?? item.created_at}`);
    // 旧版手机操作没有配对 ID，不能靠名字认领重启前的倒数。
    if (hand && hand !== "网页" && item.state === "counting") return false;
    const where = hand ?? spokeIn();
    return item.state !== "counting" || !where || reports.has(where);
  }
}
