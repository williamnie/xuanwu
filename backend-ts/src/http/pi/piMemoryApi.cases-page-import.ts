import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPiMemoryItem, getPiMemoryItem } from "../../db/repositories/pi.ts";
import { rememberInferredMemory } from "../../pi/memory/inferredMemory.ts";
import { createDefaultRouter } from "../server.ts";
import type { TestFixture } from "./piMemoryApi.testFixture.ts";

// TD-9 I1、第 5 节：列表筛选、Markdown 导出、导入接口。全部为构造数据。
const SEGMENT = { source: "src-test", inboxChatID: 7, senders: [] };
const PAST = "2020-01-01T00:00:00.000Z";

export function registerMemoryPageImportCases(testScope: TestFixture) {
  const { BASE_URL, openFixtureDatabase, request } = testScope;
  const get = (router: ReturnType<typeof createDefaultRouter>, path: string) => router.handle(new Request(`${BASE_URL}${path}`));

  async function seed() {
    const database = await openFixtureDatabase();
    createPiMemoryItem(database, { id: "pref", scope: "global", scope_id: "runner", kind: "user_preference", content: "回答先给结论",
      authority: "user_explicit", source_type: "manual_settings" });
    createPiMemoryItem(database, { id: "flow", scope: "project", scope_id: "demo", kind: "workflow", content: "部署前跑冒烟测试",
      authority: "evidence_backed", source_type: "pi_manager_cycle", citation_type: "issue", citation_id: "42" });
    createPiMemoryItem(database, { id: "off", scope: "global", scope_id: "runner", kind: "decision", content: "停用的决定",
      authority: "user_explicit", source_type: "manual_settings", disabled: 1 });
    createPiMemoryItem(database, { id: "rule-mem", scope: "global", scope_id: "runner", kind: "workflow", content: "构建失败自动重试一次",
      memory_key: "autonomy.rule.r1", authority: "user_explicit", source_type: "autonomy_rule", source_id: "r1",
      managed_by: "autonomy_rule" }, { managedBy: "autonomy_rule" });
    const [inferred] = rememberInferredMemory(database, SEGMENT, [{ text: "答应周五前发报告", kind: "commitment" }]).written;
    database.sqlite.run("update pi_memory_items set expires_at=? where id=?", [PAST, inferred!.id]);
    return { database, router: createDefaultRouter({ database }), inferredID: inferred!.id };
  }

  test("memory list filters by category, authority, scope, status (including expired) and q", async () => {
    const { router, inferredID } = await seed();
    const ids = async (query: string) => {
      const response = await get(router, `/api/pi/memory${query}`);
      expect(response.status).toBe(200);
      return (await response.json() as Array<{ id: string }>).map((item) => item.id).sort();
    };
    expect(await ids("?category=procedure")).toEqual(["flow", "rule-mem"]);
    expect(await ids("?category=fact&authority=user_explicit")).toEqual(["pref"]);
    expect(await ids("?scope=project")).toEqual(["flow"]);
    expect(await ids("?status=active")).toEqual(["flow", "pref", "rule-mem"]);
    expect(await ids("?status=disabled")).toEqual(["off"]);
    expect(await ids("?status=expired")).toEqual([inferredID]);
    expect(await ids("?q=冒烟")).toEqual(["flow"]);
    expect(await ids("?q=报告 周五")).toEqual([inferredID]);
    expect((await get(router, "/api/pi/memory?category=bogus")).status).toBe(400);
    expect((await get(router, "/api/pi/memory?status=bogus")).status).toBe(400);
  });

  test("markdown export groups by layer, notes authority and source, and puts managed memory in its own section", async () => {
    const { router } = await seed();
    const response = await get(router, "/api/pi/memory/export?format=markdown&include_disabled=false");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
    const body = await response.text();
    const section = (title: string) => body.split(`## ${title}\n`)[1]?.split("\n## ")[0] ?? "";
    expect(section("事实")).toContain("- 回答先给结论（我说的 · manual_settings）");
    expect(section("情景")).toContain("答应周五前发报告（推断 · ");
    expect(section("情景")).toContain("已过期）");
    expect(section("程序")).toContain("- 部署前跑冒烟测试（经验 · issue:42）");
    expect(section("程序")).not.toContain("构建失败自动重试一次");
    expect(section("放权规则")).toContain("- 构建失败自动重试一次（我说的 · 规则 r1）");
    expect(body).not.toContain("停用的决定");

    const withDisabled = await (await get(router, "/api/pi/memory/export?include_disabled=true")).text();
    expect(withDisabled).toContain("- 停用的决定（我说的 · manual_settings · 已停用）");
    expect((await get(router, "/api/pi/memory/export?format=json")).status).toBe(400);
  });

  test("import scan, candidate list, ignore and accept over HTTP", async () => {
    const database = await openFixtureDatabase();
    const home = await mkdtemp(join(tmpdir(), "xuanwu-memory-import-api-"));
    try {
      const codex = join(home, ".codex", "memories");
      await mkdir(codex, { recursive: true });
      await writeFile(join(codex, "memory_summary.md"), "v1\n## User preferences\n- 回答先给结论\n- 不想要的一条\n");
      const router = createDefaultRouter({ database, localSkillHomeDir: home });

      const scan = await request(router, "/api/pi/memory/import/scan", "POST", {});
      expect(scan.status).toBe(200);
      const scanned = await scan.json() as { candidates: Array<{ id: number; content: string }>; counts: { new: number }; server_local: boolean };
      expect(scanned.candidates.map((item) => item.content)).toEqual(["回答先给结论", "不想要的一条"]);
      expect(scanned.counts.new).toBe(2);
      expect(typeof scanned.server_local).toBe("boolean");
      const [keep, drop] = scanned.candidates;

      expect((await request(router, `/api/pi/memory/import/candidates/${drop!.id}/ignore`, "POST", {})).status).toBe(200);
      const accepted = await request(router, `/api/pi/memory/import/candidates/${keep!.id}/accept`, "POST", { kind: "workflow" });
      expect(accepted.status).toBe(200);
      const { memory } = await accepted.json() as { memory: { id: string } };
      expect(getPiMemoryItem(database, memory.id)).toMatchObject({ authority: "user_explicit", kind: "workflow", source_type: "import:codex" });

      const list = await (await get(router, "/api/pi/memory/import/candidates?status=new")).json() as { candidates: unknown[]; counts: Record<string, number> };
      expect(list.candidates).toEqual([]);
      expect(list.counts).toMatchObject({ new: 0, imported: 1, ignored: 1, blocked: 0 });
      expect((await request(router, `/api/pi/memory/import/candidates/${keep!.id}/accept`, "POST", {})).status).toBe(409);
      expect((await request(router, `/api/pi/memory/import/candidates/${keep!.id}/accept`, "POST", { authority: "user_explicit" })).status).toBe(400);
      expect((await request(router, "/api/pi/memory/import/candidates/999/ignore", "POST", {})).status).toBe(404);
      expect((await get(router, "/api/pi/memory/import/candidates?status=bogus")).status).toBe(400);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
}
