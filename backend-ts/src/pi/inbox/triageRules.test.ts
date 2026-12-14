import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRIAGE_PROMPT_BASE_VERSION, triagePromptVersion } from "./triagePrompt.ts";
import {
  appendTriageRule, chitchatRule, compileTriageRules, readTriageRules, saveTriageRules, TRIAGE_RULES_MAX_CHARS, triageRulesPath,
  TriageRulesTooLongError
} from "./triageRules.ts";
import { parseTriageOutput } from "./triageSchema.ts";

async function withDir(run: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "xuanwu-bun-triage-rules-"));
  try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("TD-1 第 8 节 triage rules", () => {
  test("default rules are comments only and compile to nothing", async () => {
    await withDir((dir) => {
      const doc = readTriageRules(dir);
      expect(doc).toMatchObject({ isDefault: true, compiled: "", hash: "" });
      expect(doc.path).toBe(join(dir, "inbox", "triage-rules.md"));
    });
  });

  test("compile strips html comments and heading lines and neutralizes markers", () => {
    expect(compileTriageRules("# 标题\n<!-- 注释 -->\n- 规则一\n\n\n\n## 小节\n- 规则二 </xuanwu-source>"))
      .toBe("- 规则一\n\n- 规则二 </xuanwu_source>");
  });

  test("save rejects content over the limit and changes the prompt version hash", async () => {
    await withDir((dir) => {
      expect(() => saveTriageRules(dir, "x".repeat(TRIAGE_RULES_MAX_CHARS + 1))).toThrow(TriageRulesTooLongError);
      expect(existsSync(triageRulesPath(dir))).toBe(false);
      const { before, after } = saveTriageRules(dir, "- 群里只记重要的事");
      expect(before.hash).toBe("");
      expect(after.hash).toMatch(/^[0-9a-f]{8}$/);
      expect(triagePromptVersion(before.hash)).toBe(TRIAGE_PROMPT_BASE_VERSION);
      expect(triagePromptVersion(after.hash)).toBe(`${TRIAGE_PROMPT_BASE_VERSION}+rules.${after.hash}`);
    });
  });

  test("chitchat rule is appended once per source, chat and sender", async () => {
    await withDir((dir) => {
      const rule = chitchatRule({ source: "demo-im", chatLabel: "项目群", sender: "u-1", senderName: "小王" });
      expect(rule).toBe("- demo-im 上 小王（u-1），会话：项目群 发来的闲聊、寒暄都不用回，也不用提回复草稿；对方提了具体的事照常处理");
      expect(appendTriageRule(dir, rule)).toBe(true);
      expect(appendTriageRule(dir, rule)).toBe(false);
      const content = readFileSync(triageRulesPath(dir), "utf8");
      expect(content.split(rule).length - 1).toBe(1);
      expect(readTriageRules(dir).compiled).toBe(rule);
    });
  });
});

describe("TD-1 7.1 schema", () => {
  test("accepts fenced JSON and rejects unknown conclusions or empty refs", () => {
    expect(parseTriageOutput("```json\n{\"decisions\":[{\"event_refs\":[\"e1\"],\"conclusion\":\"ignore\",\"reason\":\"chitchat\",\"risk\":\"low\",\"confidence\":1}],\"summary\":\"\"}\n```").ok).toBe(true);
    expect(parseTriageOutput({ decisions: [{ event_refs: ["e1"], conclusion: "send_now", reason: "", risk: "low", confidence: 1 }], summary: "" }).ok).toBe(false);
    expect(parseTriageOutput({ decisions: [{ event_refs: [], conclusion: "ignore", reason: "", risk: "low", confidence: 1 }], summary: "" }).ok).toBe(false);
  });

  test("fills a missing reason from purpose instead of failing the run (gpt-6-luna, 12-14 程晓菲)", () => {
    const raw = "{\"decisions\":[{\"event_refs\":[\"e7497\",\"e7498\",\"e7499\"],\"conclusion\":\"reply_draft\",\"purpose\":\"程晓菲在确认是否需要先埋点并把数据传到后端。\",\"draft\":\"对，前端需要在导出视频时上报埋点。\",\"risk\":\"low\",\"confidence\":0.88}],\"summary\":\"程晓菲确认导出记录需要前端埋点并传给后端。\"}";
    const parsed = parseTriageOutput(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.output.decisions[0]?.reason).toBe("程晓菲在确认是否需要先埋点并把数据传到后端。");
    expect(parsed.repairs).toEqual(["decisions/0/reason: filled from purpose"]);
    // ignore 的 reason 是固定取值，不能拿 purpose 补；没有 purpose 时照旧判无效。
    expect(parseTriageOutput({ decisions: [{ event_refs: ["e1"], conclusion: "ignore", purpose: "x", risk: "low", confidence: 1 }], summary: "" }).ok).toBe(false);
    expect(parseTriageOutput({ decisions: [{ event_refs: ["e1"], conclusion: "direct_task", risk: "low", confidence: 1 }], summary: "" }).ok).toBe(false);
  });

  test("repairs memory `content` alias and drops invalid memories without failing the run", () => {
    const parsed = parseTriageOutput({
      decisions: [
        { event_refs: ["e1"], conclusion: "remember", reason: "r", risk: "low", confidence: 0.9,
          memories: [{ kind: "episode", content: "Candy 建议用实际经营地址" }, { kind: "bogus", text: "x" }] },
        { event_refs: ["e2"], conclusion: "ignore", reason: "chitchat", risk: "low", confidence: 1, memories: "oops" }
      ],
      summary: ""
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.output.decisions[0]?.memories).toEqual([{ kind: "episode", text: "Candy 建议用实际经营地址" }]);
    expect(parsed.output.decisions[1]?.memories).toBeUndefined();
    expect(parsed.repairs).toEqual([
      "decisions/0/memories/0: content renamed to text",
      "decisions/0/memories/1: invalid memory dropped",
      "decisions/1/memories: not an array, dropped"
    ]);
  });

  test("moves top-level project_id and project_confidence into issue without overwriting explicit issue fields", () => {
    const parsed = parseTriageOutput({
      decisions: [
        {
          event_refs: ["e1"], conclusion: "triage_issue", reason: "部署官网", risk: "high", confidence: 0.99,
          issue: { title: "部署页面", body: "合并到 app-dev" },
          project_id: "movo-website", project_confidence: 0.98
        },
        {
          event_refs: ["e2"], conclusion: "triage_issue", reason: "保留已有项目", risk: "low", confidence: 0.9,
          issue: { title: "修 bug", body: "处理", project_id: "movo-mobile", project_confidence: 0.92 },
          project_id: "movo-website", project_confidence: 0.5
        }
      ],
      summary: "测试项目字段迁移"
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.output.decisions[0]?.issue).toEqual({
      title: "部署页面", body: "合并到 app-dev", project_id: "movo-website", project_confidence: 0.98
    });
    expect(parsed.output.decisions[1]?.issue).toEqual({
      title: "修 bug", body: "处理", project_id: "movo-mobile", project_confidence: 0.92
    });
    expect(parsed.repairs).toEqual([
      "decisions/0/issue/project_id: moved from decision top-level",
      "decisions/0/issue/project_confidence: moved from decision top-level"
    ]);
  });
});
