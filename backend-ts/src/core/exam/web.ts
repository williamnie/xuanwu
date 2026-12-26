import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { newCode } from "../web/browsers.ts";
import { type Lab, startLab } from "../web/server.ts";
import type { State } from "../web/state.ts";
import { fauxBrain } from "./faux.ts";

/** 考题里开一个真的网页服务，模型照剧本念。 */
export const dirs: string[] = [];
export let lab: Lab | undefined;
/** 自己开的，也交给它收。 */
export function keepLab(own: Lab): Lab { return lab = own; }
export function closeWeb(): void { lab?.stop(); lab = undefined; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); }

export async function openWeb(steps: FauxResponseStep[] = [], dir = mkdtempSync(join(tmpdir(), "xuanwu-web-")), real = false, home = dir, old?: { db: string; url: string }) {
  if (!dirs.includes(dir)) dirs.push(dir);
  const faux = await fauxBrain(steps);
  lab = await startLab({ dir, port: 0, brain: faux.brain, researcher: real ? faux.brain : undefined, home, old });
  const url = lab.url;
  // 真用时先认浏览器：拿一次性的码换凭据。
  const cookie = real ? await enter(url, newCode(dir)) : "";
  const get = (path: string, init: { signal?: AbortSignal } = {}) => fetch(`${url}${path}`, { ...init, headers: { cookie } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/${path}`, { method: "POST", headers: { "content-type": "application/json", cookie, ...headers }, body: JSON.stringify(body) });
  const state = async () => await (await get("/api/state")).json() as State;
  const until = async (good: (state: State) => boolean, seconds = 8): Promise<State> => {
    for (const end = Date.now() + seconds * 1000; ;) {
      const now = await state();
      if (good(now)) return now;
      if (Date.now() > end) throw new Error(`等不到：${good} ${JSON.stringify(now).slice(0, 1500)}`);
      await Bun.sleep(30);
    }
  };
  /** 像网页那样：开着页面，但不自动报告“摆出来了”。 */
  const watch = async () => {
    const stop = new AbortController();
    const response = await get("/api/events", { signal: stop.signal });
    const reader = response.body!.getReader();
    const seen: State[] = [];
    void (async () => {
      let rest = "";
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) return;
        rest += new TextDecoder().decode(value);
        const parts = rest.split("\n\n");
        rest = parts.pop()!;
        for (const part of parts) if (part.startsWith("data: ")) seen.push(JSON.parse(part.slice(6)));
      }
    })();
    return { seen, close: () => stop.abort() };
  };
  return { ...faux, dir, url, cookie, get, post, state, until, watch, world: lab.world!, stop: lab.stop };
}
/** 填码，换回浏览器以后带着的凭据。 */
export async function enter(url: string, code: string): Promise<string> {
  const answer = await fetch(`${url}/api/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
  return answer.ok ? answer.headers.get("set-cookie")!.split(";")[0] : "";
}
export const talk = (state: State, how: string) => state.talk.filter(line => line.how === how).map(line => line.text);
