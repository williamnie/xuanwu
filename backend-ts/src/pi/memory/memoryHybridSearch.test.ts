import { afterEach, describe, expect, test } from "bun:test";
import { createPiMemoryItem, deletePiMemoryItem, getPiMemoryItem, updatePiMemoryItem } from "../../db/repositories/pi/memoryItems.ts";
import { memorySubtractionAndFtsMigration } from "../../db/schema/150_memory_subtraction_and_fts.ts";
import { insertProject, useTestDatabase } from "../../testing/harness.ts";
import { knowLookup } from "../brain/knowLookup.ts";
import { AGENT_IMPORT_KIND, AGENT_IMPORT_SOURCE } from "./memoryPolicy.ts";
import { ensureMemoryFtsSynced, queryMemoryFts, rollbackAgentMemorySubtraction } from "./memoryFts.ts";
import { setMemorySemanticScorer } from "./memoryHybridSearch.ts";
import { MEMORY_SCAN_LIMIT, rankMemoryCandidates } from "./memoryRetrieval.ts";

const openDb = useTestDatabase("memory-hybrid-");

afterEach(() => {
  setMemorySemanticScorer(null);
});

describe("M2.3 记忆减法迁移与混合检索", () => {
  test("150 迁移把导入编码笔记无损迁到 project，并可通过备份表完整回滚", async () => {
    const db = await openDb();
    const at = new Date().toISOString();
    // 模拟迁移前状态：导入编码笔记落在 memory_type='user'
    db.sqlite.run(
      `insert into pi_memory_items(id,scope,scope_id,kind,content,source_type,source_id,confidence,pinned,disabled,memory_type,layer,authority,memory_key,created_at,updated_at)
       values(?,?,?,?,?,?,?,?,0,0,'user','long_term','source_inferred',?,?,?)`,
      ["imp-old-1", "global", "", AGENT_IMPORT_KIND, "Codex 排障笔记：Bun sqlite WAL 模式", AGENT_IMPORT_SOURCE, "1", "medium", `agent.${"a".repeat(64)}`, at, at]
    );
    db.sqlite.run(
      `insert into pi_memory_items(id,scope,scope_id,kind,content,source_type,source_id,confidence,pinned,disabled,memory_type,layer,authority,memory_key,created_at,updated_at)
       values(?,?,?,?,?,?,?,?,0,0,'user','long_term','user_explicit',?,?,?)`,
      ["user-pref-1", "global", "runner", "user_preference", "喜欢简洁结论先行", "onboarding", "", "high", "pref.concise", at, at]
    );

    // 重跑 150 迁移 SQL（幂等）
    db.sqlite.exec(memorySubtractionAndFtsMigration.sql);
    expect(getPiMemoryItem(db, "imp-old-1")?.memory_type).toBe("project");
    expect(getPiMemoryItem(db, "imp-old-1")?.disabled).toBe(0);
    expect(getPiMemoryItem(db, "user-pref-1")?.memory_type).toBe("user");

    // 回滚验证：一条不删，原样还原
    const restored = rollbackAgentMemorySubtraction(db);
    expect(restored).toBe(1);
    expect(getPiMemoryItem(db, "imp-old-1")?.memory_type).toBe("user");
  });

  test("新导入的编码笔记默认落为 memory_type='project'；自动上下文隔离编码笔记，按需检索可查", async () => {
    const db = await openDb();
    insertProject(db, "xuanwu");
    const imported = createPiMemoryItem(db, {
      id: "imp-new-1",
      scope: "project",
      scope_id: "xuanwu",
      kind: AGENT_IMPORT_KIND,
      content: "玄武项目打包必须用 bun build --compile",
      source_type: AGENT_IMPORT_SOURCE,
      authority: "source_inferred",
      memory_key: `agent.${"b".repeat(64)}`
    });
    expect(imported.memory_type).toBe("project");

    createPiMemoryItem(db, {
      id: "personal-1",
      scope: "global",
      scope_id: "runner",
      kind: "user_preference",
      content: "我喜欢晚上十点自动关闭智能鱼缸灯",
      source_type: "onboarding",
      authority: "user_explicit",
      memory_key: "pref.fish_tank"
    });

    // 自动检索默认不混入编码笔记
    const autoDefault = rankMemoryCandidates(db, [
      { scope: "global", scopeId: "runner" },
      { scope: "project", scopeId: "xuanwu" }
    ], { query: "打包 鱼缸灯" });
    expect(autoDefault.candidates.some((c) => c.item.id === "imp-new-1")).toBe(false);
    expect(autoDefault.candidates.some((c) => c.item.id === "personal-1")).toBe(true);

    // 显式按项目或关键词通过 knowLookup 查库时依然可查到该项目编码笔记
    const projectResult = knowLookup(db, { project: "xuanwu", query: "打包" });
    expect((projectResult.memories as Array<{ id: string }>).some((m) => m.id === "imp-new-1")).toBe(true);
    const fishResult = knowLookup(db, { query: "鱼缸灯" });
    expect((fishResult.memories as Array<{ id: string }>).some((m) => m.id === "personal-1")).toBe(true);
  });

  test("FTS5 + BM25 突破 512 条窗口限制召回历史老记忆，且增改删实时同步索引", async () => {
    const db = await openDb();
    const oldTime = new Date("2025-01-01T00:00:00Z");
    const target = createPiMemoryItem(db, {
      id: "old-gem",
      scope: "global",
      scope_id: "runner",
      kind: "user_preference",
      content: "每年十二月体检前三天不吃海鲜，首选协和国际部",
      source_type: "onboarding",
      authority: "user_explicit",
      memory_key: "pref.health_check"
    }, { now: oldTime });

    // 插入超过 MEMORY_SCAN_LIMIT (512) 条更新的记忆，把 old-gem 挤出 512 窗口
    const baseMs = Date.parse("2026-06-01T00:00:00Z");
    db.sqlite.transaction(() => {
      for (let i = 0; i < MEMORY_SCAN_LIMIT + 15; i++) {
        const ts = new Date(baseMs + i * 1000).toISOString();
        db.sqlite.run(
          `insert into pi_memory_items(id,scope,scope_id,kind,content,source_type,source_id,confidence,pinned,disabled,memory_type,layer,authority,memory_key,created_at,updated_at)
           values(?,?,?,?,?,?,?,?,0,0,'user','long_term','user_explicit',?,?,?)`,
          [`filler-${i}`, "global", "runner", "user_preference", `日常普通记录编号 ${i}`, "onboarding", "", "medium", `filler.${i}`, ts, ts]
        );
      }
    })();

    const ranked = rankMemoryCandidates(db, [{ scope: "global", scopeId: "runner" }], { query: "体检 海鲜 协和" });
    expect(ranked.scanLimited).toBe(true);
    expect(ranked.candidates.some((c) => c.item.id === target.id)).toBe(true);
    expect(ranked.candidates[0]?.item.id).toBe(target.id);
    expect(ranked.candidates[0]?.reason).toContain("bm25#");

    // 更新后搜旧词不再命中、搜新词命中
    updatePiMemoryItem(db, target.id, { content: "改到和睦家做年度眼科复查" });
    const afterUpdateOld = queryMemoryFts(db, { query: "协和 海鲜", scopes: [{ scope: "global", scopeId: "runner" }] });
    expect(afterUpdateOld.some((h) => h.memory_id === target.id)).toBe(false);
    const afterUpdateNew = queryMemoryFts(db, { query: "眼科 复查", scopes: [{ scope: "global", scopeId: "runner" }] });
    expect(afterUpdateNew.some((h) => h.memory_id === target.id)).toBe(true);

    // 删除后从索引移除
    deletePiMemoryItem(db, target.id);
    expect(queryMemoryFts(db, { query: "眼科 复查", scopes: [{ scope: "global", scopeId: "runner" }] })).toHaveLength(0);
  });

  test("可插拔 MemorySemanticScorer 通过 RRF 混合融合召回无字面重叠的语义相关记忆", async () => {
    const db = await openDb();
    createPiMemoryItem(db, {
      id: "sem-1",
      scope: "global",
      scope_id: "runner",
      kind: "user_preference",
      content: "买笔记本优先看 32GB 内存和静音散热，预算两万以内",
      source_type: "onboarding",
      authority: "user_explicit",
      memory_key: "pref.laptop"
    });
    createPiMemoryItem(db, {
      id: "sem-2",
      scope: "global",
      scope_id: "runner",
      kind: "user_preference",
      content: "周会习惯周一下午三点开",
      source_type: "onboarding",
      authority: "user_explicit",
      memory_key: "pref.meeting"
    });
    ensureMemoryFtsSynced(db);

    // 查询词「选一台新电脑」与「笔记本 / 内存」无字面重叠，靠注入的 semanticScorer 召回
    const res = rankMemoryCandidates(db, [{ scope: "global", scopeId: "runner" }], {
      query: "选一台新电脑",
      semanticScorer: ({ candidates }) => candidates
        .filter((c) => c.id === "sem-1")
        .map((c) => ({ id: c.id, score: 0.93 }))
    });
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]?.item.id).toBe("sem-1");
    expect(res.candidates[0]?.reason).toContain("semantic#1");
  });
});
