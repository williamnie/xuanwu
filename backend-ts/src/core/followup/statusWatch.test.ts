import { expect, test } from "bun:test";
import { statusWatchPackage } from "./statusWatch.ts";

test("状态页只查已登记的目标，旧缓存和登录页不能当恢复", async () => {
  const url = "https://status.example.invalid/service-a.json", now = 1_800_000_000_000;
  const seen: Array<{ url: string; method: string | undefined; redirect?: RequestRedirect }> = [];
  let reply = Response.json({ objectKey: "service-a", targetVersion: "B", health: "fault", observedAt: now });
  const pack = statusWatchPackage({
    profiles: () => [
      { id: "service-a", label: "服务状态", url, objectKey: "service-a", targetVersion: "B" },
      { id: "broken", label: "配置不全", url: "http://status.example.invalid", objectKey: "other", targetVersion: "B" },
    ],
    now: () => now,
    fetch: async (url, options) => { seen.push({ url, method: options.method, redirect: options.redirect }); return reply; },
  });
  const sources = pack.watchSources!();
  expect(sources.map(one => one.label)).toEqual(["服务状态"]);
  const [source] = sources;
  const read = () => source.read!({ cursor: null, through: null, since: now - 1_000_000, signal: new AbortController().signal });
  expect(await read()).toMatchObject({ coverage: "complete", records: [{ verified: true, health: "fault", targetVersion: "B" }] });
  reply = Response.json({ objectKey: "service-a", targetVersion: "B", health: "healthy", observedAt: now - 1_000_000 });
  expect(await read()).toMatchObject({ coverage: "unknown", records: [] });
  reply = new Response("<title>Login</title>", { headers: { "content-type": "text/html" } });
  expect(await read()).toMatchObject({ coverage: "unknown", records: [] });
  reply = Response.json({ objectKey: "service-a", targetVersion: "A", health: "healthy", observedAt: now });
  expect(await read()).toMatchObject({ coverage: "unknown", records: [] });
  expect(seen).toEqual(Array.from({ length: 4 }, () => ({ url, method: "GET", redirect: "error" })));
});
