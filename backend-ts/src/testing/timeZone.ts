import { afterAll, beforeAll } from "bun:test";

/**
 * 用户没选时区时，玄武用服务器时区（userSchedule.systemTimeZone）。依赖默认时区的测试在本文件内
 * 固定进程时区，结束时还原，避免随跑测试的机器变化，也不影响其他测试文件。
 */
export function useProcessTimeZone(timeZone: string): void {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}
