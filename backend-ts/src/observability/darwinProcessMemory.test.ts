import { describe, expect, test } from "bun:test";
import {
  collectDarwinPhysicalFootprints,
  readProcessResidentBytes,
  RUSAGE_INFO_V4_BYTES
} from "./darwinProcessMemory.ts";

describe("darwinProcessMemory", () => {
  test("RUSAGE_INFO_V4 buffer 大小足以容纳 macOS struct rusage_info_v4 (>= 296 字节)", () => {
    expect(RUSAGE_INFO_V4_BYTES).toBeGreaterThanOrEqual(296);
  });

  test("macOS 下连续高频采样 proc_pid_rusage 与 GC 不会踩坏堆内存", async () => {
    if (process.platform !== "darwin") return;
    const footprints = await collectDarwinPhysicalFootprints([process.pid]);
    expect(footprints.get(process.pid)).toBeGreaterThan(0);

    for (let i = 0; i < 200; i++) {
      const bytes = readProcessResidentBytes(process.pid);
      expect(typeof bytes).toBe("number");
      expect(bytes!).toBeGreaterThan(0);
      if (i % 50 === 0) Bun.gc(true);
    }
    Bun.gc(true);
  });
});
