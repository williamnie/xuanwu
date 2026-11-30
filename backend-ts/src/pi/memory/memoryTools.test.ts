import { describe } from "bun:test";

import { registerRemembersAnExplicitPreferenceAsActive } from "./memoryToolsRemembersAnExplicitPreferenceAsActive.cases.ts";
import { registerRetrievesProjectPolicyMemoryWithCorrect } from "./memoryToolsRetrievesProjectPolicyMemoryWithCorrect.cases.ts";
import { registerRejectsEveryForgedOrMismatchedExperience } from "./memoryToolsRejectsEveryForgedOrMismatchedExperience.cases.ts";



describe("PI memory tools", () => {
  registerRemembersAnExplicitPreferenceAsActive();
  registerRetrievesProjectPolicyMemoryWithCorrect();
  registerRejectsEveryForgedOrMismatchedExperience();
});
