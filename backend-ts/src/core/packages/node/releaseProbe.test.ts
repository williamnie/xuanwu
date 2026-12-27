import { expect, test } from "bun:test";
import { openReleaseProbe } from "./releaseProbe.ts";

const oid = "b".repeat(40), old = "a".repeat(40);
const profile = { adapter: "version-json", resource: "dev", checks: ["export"] };
const resources = JSON.stringify({ dev: { url: "https://checks.example.invalid/versions", environment: "preview" } });

test("只读已登记的版本核对地址，把实际返回的运行和环境版本分开", async () => {
  const seen: string[] = [];
  const probe = openReleaseProbe(resources, (async (url, init) => {
    seen.push(String(url));
    expect(init?.redirect).toBe("error");
    return Response.json({ sourceOid: oid, runId: "r-b", state: "succeeded", servedVersion: old, checks: { export: false, extra: true } });
  }) as typeof fetch);
  expect(await probe(profile, "preview", oid)).toEqual({ sourceOid: oid, runId: "r-b", state: "succeeded", servedVersion: old, checks: { export: false } });
  expect(seen).toEqual([`https://checks.example.invalid/versions?sourceOid=${oid}&environment=preview`]);
  expect(await probe(profile, "production", oid)).toEqual({ state: "unknown", checks: {} });
  expect(await probe({ ...profile, resource: "https://elsewhere.invalid" }, "preview", oid)).toEqual({ state: "unknown", checks: {} });
  expect(seen).toHaveLength(1);
});

test("旧版本的成功状态和重定向都不能当成当前版本的上线结果", async () => {
  let stale = true;
  const probe = openReleaseProbe(resources, (async () => stale
    ? Response.json({ sourceOid: old, runId: "old-run", state: "succeeded", servedVersion: old, checks: { export: true } })
    : new Response(null, { status: 302, headers: { location: "https://elsewhere.invalid" } })) as typeof fetch);
  expect(await probe(profile, "preview", oid)).toEqual({ state: "unknown", checks: {} });
  stale = false;
  expect(await probe(profile, "preview", oid)).toEqual({ state: "unknown", checks: {} });
});
