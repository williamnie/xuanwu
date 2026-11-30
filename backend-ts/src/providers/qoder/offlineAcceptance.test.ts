import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { roots } from "./offlineAcceptanceFixtureBASE_URL.ts";
import { registerWalksEnabledAgentProfileIssueRun } from "./offlineAcceptanceWalksEnabledAgentProfileIssueRun.cases.ts";
import { registerKeepsConcurrentInterruptScopedClearsLeases } from "./offlineAcceptanceKeepsConcurrentInterruptScopedClearsLeases.cases.ts";

afterEach(async () => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) await rm(root, { force: true, recursive: true });
  }
});

describe("Qoder Q6 offline acceptance", () => {
  registerWalksEnabledAgentProfileIssueRun();
  registerKeepsConcurrentInterruptScopedClearsLeases();
});
