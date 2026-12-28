import { expect, test } from "bun:test";
import { accountProblem, agyAccount } from "./agyAccount.ts";

/** 考题：agy 装着，但账号被 Google 拦了，要在派活之前就看得出来。话是真的 agy 1.6.4 说的。 */
const BLOCKED = "Fetching available models...\nError: Eligibility check failed: Your current account is not eligible for Antigravity. Verify your account to continue.\n\nhttps://accounts.google.com/x?plt=SECRET";

test("账号要验证、没登录的说清楚该怎么办，不带验证链接；断网之类说不准的不算账号有毛病", () => {
  expect(accountProblem(1, BLOCKED)).toMatch(/验证/);
  expect(accountProblem(1, BLOCKED)).not.toContain("http");
  expect(accountProblem(1, "Error: not signed in; run `agy login` to sign in first")).toMatch(/登录/);
  expect(accountProblem(1, "dial tcp: i/o timeout")).toBeUndefined();
  expect(accountProblem(0, "gemini-4-neon-high")).toBeUndefined();
});

test("问的时候不等它；坏着的隔十分钟再看，好的隔一小时；主人点了重新认就马上看", async () => {
  let at = 0, asked = 0, answer = { code: 1, text: BLOCKED };
  const account = agyAccount({ now: () => at, ask: async () => { asked++; return answer; } });
  expect(account.problem()).toBeUndefined();
  await Bun.sleep(1);
  expect(account.problem()).toMatch(/验证/);
  expect(asked).toBe(1);
  answer = { code: 0, text: "" };
  at += 10 * 60_000;
  account.problem();
  await Bun.sleep(1);
  expect([account.problem(), asked]).toEqual([undefined, 2]);
  at += 59 * 60_000;
  account.problem();
  expect(asked).toBe(2);
  answer = { code: 1, text: BLOCKED };
  await account.look();
  expect([asked, /验证/.test(account.problem() ?? "")]).toEqual([3, true]);
});
