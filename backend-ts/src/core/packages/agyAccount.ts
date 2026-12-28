import { MINUTE } from "../clock.ts";
import { bt } from "../../i18n/text.ts";
import { installed, ownPath } from "./terminals.ts";

interface Told { code: number; text: string }

/** `agy models` 说的话里，能断定是账号用不了的才算；断网、超时说不准，不算。原话里有验证链接，不带出来。 */
export function accountProblem(code: number, text: string): string | undefined {
  if (code === 0) return undefined;
  if (/not eligible|verify your account/i.test(text)) return bt("b.providers.antigravity.account.verify");
  if (/not (signed|logged) in|sign in again/i.test(text)) return bt("b.providers.antigravity.account.signIn");
}

async function askAgy(): Promise<Told | undefined> {
  const bin = installed("agy");
  if (!bin) return undefined;
  const child = Bun.spawn([bin, "models"], { stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 30_000, env: { ...process.env, PATH: ownPath(), XUANWU_MANAGED_EXECUTION: "1", XUANWU_SEARCH_KEY: "" } });
  const text = await new Response(child.stderr).text();
  return { code: await child.exited, text };
}

/** agy 装着不等于能用：账号被拦时它照样起得来、开得了会话。问一次要五秒左右，所以在后台问，这里只报上次问到的。 */
export function agyAccount({ now = Date.now, ask = askAgy }: { now?(): number; ask?(): Promise<Told | undefined> } = {}) {
  let known: string | undefined, next = 0, asking: Promise<void> | undefined;
  const look = () => asking ??= ask().then(told => { known = told && accountProblem(told.code, told.text); }, () => undefined)
    .finally(() => { next = now() + (known ? 10 : 60) * MINUTE; asking = undefined; });
  return { look, problem(): string | undefined { if (now() >= next) void look(); return known; } };
}
