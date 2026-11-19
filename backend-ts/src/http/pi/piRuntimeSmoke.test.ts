import { describe } from "bun:test";
import { createTestFixture } from "./piRuntimeSmoke.testFixture.ts";
import { registerKeepsSoulFinalInControlledCases } from "./piRuntimeSmoke.cases-keeps-soul-final-in-controlled.ts";
import { registerAssemblesPiRuntimeToolsFromCases } from "./piRuntimeSmoke.cases-assembles-pi-runtime-tools-from.ts";
import { registerRollsAnOverBudgetImCases } from "./piRuntimeSmoke.cases-rolls-an-over-budget-im.ts";
import { registerInjectsOnlyAuthorizedSkillMetadataCases } from "./piRuntimeSmoke.cases-injects-only-authorized-skill-metadata.ts";
import { registerResetsConversationHistoryCases } from "./piRuntimeSmoke.cases-resets-conversation-history.ts";
import { registerKeepsStableRulesOutOfTurnUpdatesCases } from "./piRuntimeSmoke.cases-keeps-stable-rules-out-of-turn-updates.ts";

const fixture = createTestFixture();

describe("Bun PI runtime v1 smoke", () => {
  registerKeepsSoulFinalInControlledCases(fixture);
  registerAssemblesPiRuntimeToolsFromCases(fixture);
  registerRollsAnOverBudgetImCases(fixture);
  registerInjectsOnlyAuthorizedSkillMetadataCases(fixture);
  registerKeepsStableRulesOutOfTurnUpdatesCases(fixture);
  registerResetsConversationHistoryCases(fixture);
});
