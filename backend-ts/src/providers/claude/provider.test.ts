import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { tempRoots } from "./providerTestFixtures.ts";
import { registerSDKFullUnattendedUsesExplicitBypass } from "./providerSDKFullUnattendedUsesExplicitBypass.cases.ts";
import { registerReportsExplicitLocalCLILoginAnd } from "./providerReportsExplicitLocalCLILoginAnd.cases.ts";
import { registerCancelledClaudeRunDoesNotFail } from "./providerCancelledClaudeRunDoesNotFail.cases.ts";

afterEach(async () => {
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

describe("Claude Code provider", () => {
  registerSDKFullUnattendedUsesExplicitBypass();
  registerReportsExplicitLocalCLILoginAnd();
  registerCancelledClaudeRunDoesNotFail();
});
