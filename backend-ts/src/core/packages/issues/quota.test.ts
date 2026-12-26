import { expect, test } from "bun:test";
import { quota } from "./quota.ts";

test("只认额度错误，读出代码 AI 给的重置时刻或等待时长", () => {
  const now = new Date("2027-03-08T10:00").getTime(), at = now + 4 * 3600_000;
  for (const raw of [
    "You've hit your usage limit. Please try again at 2:00 PM.",
    "You have hit your ChatGPT usage limit (pro plan). Try again in ~240 min.",
    "You've hit your usage limit. Try again at Mar 8th, 2027 2:00 PM.",
    "You've hit your limit · resets 2:00pm",
    "模型额度用完了，约 240 分钟后恢复。",
    JSON.stringify({ type: "usage_limit_reached", resets_at: new Date(at).toISOString() }),
    JSON.stringify({ error: { type: "usage_limit_reached", resets_at: at / 1000 } }),
    "usage_limit_reached: resets_in_seconds=14400",
  ]) expect(quota(raw, now)).toEqual({ at });
  expect(quota("You've hit your 5-hour limit · resets 11:50pm (America/Los_Angeles)", Date.parse("2026-10-31T21:00Z"))).toEqual({ at: Date.parse("2026-11-01T06:50Z") });
  expect(quota("额度用完了", now)).toEqual({});
  expect(quota("usage_limit_reached: resets_at=123", now)).toEqual({});
  for (const message of ["HTTP 429 Too Many Requests", "fetch failed", "disk quota exceeded", "请求超时", "测试没过"]) expect(quota(message, now)).toBeUndefined();
});
