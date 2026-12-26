import { dayKey } from "../clock.ts";
import { list, type Location, manifest, why } from "./archive.ts";
import { snapshot } from "./snapshot.ts";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<{ where: Location; now: number }>) => {
  const { where, now } = data;
  let last: number | undefined, skipped: string[] | undefined;
  try {
    snapshot(where, now, (at, left) => { last = at; skipped = left; });
    self.postMessage({ last, skipped });
  } catch (error) {
    // 重启后第一次备份也可能失败，仍显示上次成功的时间。
    try {
      for (const saved of list(where)) {
        if (last || saved.day === dayKey(now)) continue;
        try { last = manifest(saved).at; } catch { /* 不认损坏的清单 */ }
      }
    } catch { /* 整个目录都读不到 */ }
    self.postMessage({ last, error: why(error) });
  }
};
