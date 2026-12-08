import { expect, test, describe } from "bun:test";
import { listAttentionInboxItems, listIntakeRuns } from "../../db/repositories/intakeRuns.ts";
import { createPiMemoryItem } from "../../db/repositories/pi.ts";
import { readSkillRegistry } from "../../skills/registry.ts";
import { runIntakeSkill, type LlmIntakeRequest } from "./llmIntake.ts";
import { openFixtureDatabase, FIXTURE_SKILLS, item, ignoredModel, createChatBundle, createAttachmentBundle } from "./llmIntakeTestFixtures.ts";

describe("LLM intake runs", () => {
  test("runs fixture intake skill with controlled OCR and raw-event summaries", async () => {
      const db = await openFixtureDatabase();
      const fixture = createAttachmentBundle(db);
      createPiMemoryItem(db, {
        content: "Fixture source maps login screenshots to demo project candidates.",
        id: "fixture-source-memory",
        kind: "source_project_hint",
        scope: "source",
        scope_id: "fixture-im"
      });
      createPiMemoryItem(db, {
        content: "Demo project login failures should preserve screenshot evidence.",
        id: "fixture-project-memory",
        kind: "project_policy",
        scope: "project",
        scope_id: "demo"
      });
      const skill = readSkillRegistry({
        availableTools: [{ name: "source.fetch_context", permission: "read" }],
        roots: [{ label: "fixture", path: FIXTURE_SKILLS }]
      }).items.find((item) => item.id === "fixture-intake");
      let captured: LlmIntakeRequest | undefined;

      const result = await runIntakeSkill(db, fixture.bundle, async (request) => {
        captured = request;
        return {
          inbox_items: [item("登录截图报错", "bug_report", fixture.bundle.evidence_refs, 0.93, "high")],
          ignored_groups: []
        };
      }, { modelPolicy: { intake_model: "main-intake-model" }, skill });

      expect(result.run.skill_id).toBe("fixture-intake");
      expect(result.run.model).toBe("main-intake-model");
      expect(result.created_items).toHaveLength(1);
      expect(captured?.input.context_bundle.raw_event_summaries[0]).toMatchObject({
        summary: "用户截图显示登录页 500",
        attachments: [expect.objectContaining({
          ocr_text: "500 Internal Server Error",
          vision_summary: "login page screenshot with red 500 error"
        })]
      });
      expect(captured?.input.context_retrieval.memory_items.map((item) => item.id)).toEqual([
        "fixture-source-memory",
        "fixture-project-memory"
      ]);
      expect(captured?.prompt).toContain("context_retrieval");
      expect(captured?.prompt).toContain("Fixture source maps login screenshots");
      expect(captured?.prompt).toContain("pi_memory_items/fixture-source-memory");
      expect(captured?.prompt).toContain("raw_event_summaries");
      expect(captured?.prompt).toContain("500 Internal Server Error");
      expect(captured?.prompt).toContain("login page screenshot with red 500 error");
      expect(captured?.prompt).not.toContain("very-large-raw-payload");
      expect(captured?.prompt).not.toContain("file:///tmp/raw-login.png");
      expect(captured?.prompt).not.toContain("remote-secret-ref");
    });

  test("applies source policy to automatic intake while manual uses the same runtime path", async () => {
      const db = await openFixtureDatabase();
      const scheduled = createChatBundle(db, "schedule");
      const policy = { frequency_limit_ms: 60_000, intake_mode: "scheduled_llm_triage" as const };

      await runIntakeSkill(db, scheduled.bundle, ignoredModel, { sourcePolicy: policy });
      const blocked = createChatBundle(db, "schedule");
      await expect(runIntakeSkill(db, blocked.bundle, ignoredModel, { sourcePolicy: policy }))
        .rejects.toThrow("frequency_limited");

      const manual = createChatBundle(db, "manual");
      const result = await runIntakeSkill(db, manual.bundle, ignoredModel, {
        sourcePolicy: { automatic_intake_enabled: false, intake_mode: "manual_only" }
      });

      expect(result.run.status).toBe("succeeded");
      expect(listIntakeRuns(db, { status: "succeeded" })).toHaveLength(2);
    });

  test("retrying the same evidence updates the inbox item instead of duplicating it", async () => {
      const db = await openFixtureDatabase();
      const fixture = createChatBundle(db);
      const first = await runIntakeSkill(db, fixture.bundle, async () => ({
        inbox_items: [item("初次标题", "bug_report", [`external_event:${fixture.bug}`], 0.8, "medium")],
        ignored_groups: []
      }));
      const second = await runIntakeSkill(db, fixture.bundle, async () => ({
        inbox_items: [item("更新标题", "bug_report", [`external_event:${fixture.bug}`], 0.9, "high")],
        ignored_groups: []
      }));

      const savedItems = listAttentionInboxItems(db, { source: fixture.bundle.source });
      expect(savedItems).toHaveLength(1);
      expect(savedItems[0]).toMatchObject({
        id: first.created_items[0].id,
        intake_run_id: second.run.id,
        title: "更新标题",
        urgency: "high"
      });
      expect(listIntakeRuns(db, { bundleId: fixture.bundle.id })).toHaveLength(2);
    });

});
