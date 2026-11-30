import { describe } from "bun:test";

import { registerDefinesSchemasAndDelegatesToolCalls } from "./runnerActionToolsDefinesSchemasAndDelegatesToolCalls.cases.ts";
import { registerExecutesSafeReadsAndLowRisk } from "./runnerActionToolsExecutesSafeReadsAndLowRisk.cases.ts";
import { registerReturnsCompactExecutionStatusForOne } from "./runnerActionToolsReturnsCompactExecutionStatusForOne.cases.ts";
import { registerKeepsConfirmRequiredActionsPendingAnd } from "./runnerActionToolsKeepsConfirmRequiredActionsPendingAnd.cases.ts";
import { registerDelegatedRunnerChatBatchEnqueuesAll } from "./runnerActionToolsDelegatedRunnerChatBatchEnqueuesAll.cases.ts";
import { registerRendersRepoContextPackIntoIssue } from "./runnerActionToolsRendersRepoContextPackIntoIssue.cases.ts";
import { registerListsTheCurrentCodeAgentsAnd } from "./runnerActionToolsListsTheCurrentCodeAgentsAnd.cases.ts";



describe("PI runner action tools", () => {
  registerDefinesSchemasAndDelegatesToolCalls();
  registerExecutesSafeReadsAndLowRisk();
  registerReturnsCompactExecutionStatusForOne();
  registerKeepsConfirmRequiredActionsPendingAnd();
  registerDelegatedRunnerChatBatchEnqueuesAll();
  registerRendersRepoContextPackIntoIssue();
  registerListsTheCurrentCodeAgentsAnd();
});
