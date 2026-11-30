import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { tempRoots } from "./issue-supervisor-recoveryTestFixtures.ts";
import { registerDefinesDiagnosisCodesDecisionJSONSchema } from "./issue-supervisor-recoveryDefinesDiagnosisCodesDecisionJSONSchema.cases.ts";
import { registerMigratesLegacyDatabasesWithSupervisorEvent } from "./issue-supervisor-recoveryMigratesLegacyDatabasesWithSupervisorEvent.cases.ts";

afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

describe("PI issue supervisor recovery contract", () => {
  registerDefinesDiagnosisCodesDecisionJSONSchema();
  registerMigratesLegacyDatabasesWithSupervisorEvent();
});
