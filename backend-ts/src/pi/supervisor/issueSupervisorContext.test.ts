import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { tempRoots } from "./issueSupervisorContextTestFixtures.ts";
import { registerScheduledWaitsDoNotInventRate } from "./issueSupervisorContextScheduledWaitsDoNotInventRate.cases.ts";
import { registerMarksExhaustedCandidateAfterTwoRecoveries } from "./issueSupervisorContextMarksExhaustedCandidateAfterTwoRecoveries.cases.ts";
import { registerKeepsTheFirstThreadStartTimeout } from "./issueSupervisorContextKeepsTheFirstThreadStartTimeout.cases.ts";
import { registerCanOmitRepeatedGitScansFor } from "./issueSupervisorContextCanOmitRepeatedGitScansFor.cases.ts";

afterEach(async () => {
  while (tempRoots.length > 0) await rm(tempRoots.pop() ?? "", { recursive: true, force: true });
});

describe("PI issue supervisor context builder", () => {
  registerScheduledWaitsDoNotInventRate();
  registerMarksExhaustedCandidateAfterTwoRecoveries();
  registerKeepsTheFirstThreadStartTimeout();
  registerCanOmitRepeatedGitScansFor();
});
