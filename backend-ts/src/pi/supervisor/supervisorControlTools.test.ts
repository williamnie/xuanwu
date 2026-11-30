import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { tempRoots } from "./supervisorControlToolsTestFixtures.ts";
import { registerPublishesDeterministicSchemasWithReadWrite } from "./supervisorControlToolsPublishesDeterministicSchemasWithReadWrite.cases.ts";
import { registerKeepsDestructiveWorkCancellationPendingEven } from "./supervisorControlToolsKeepsDestructiveWorkCancellationPendingEven.cases.ts";
import { registerDeniesRetryWhileATerminalRun } from "./supervisorControlToolsDeniesRetryWhileATerminalRun.cases.ts";

afterEach(async () => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) await rm(root, { force: true, recursive: true });
  }
});

describe("Supervisor Work/Run control tools", () => {
  registerPublishesDeterministicSchemasWithReadWrite();
  registerKeepsDestructiveWorkCancellationPendingEven();
  registerDeniesRetryWhileATerminalRun();
});
