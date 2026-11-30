import { describe } from "bun:test";

import { registerDelegatedModeOnlyAutoExecutesActions } from "./runnerActionGateDelegatedModeOnlyAutoExecutesActions.cases.ts";
import { registerAllIMRunnerChatSourcesAuthorize } from "./runnerActionGateAllIMRunnerChatSourcesAuthorize.cases.ts";
import { registerDelegatedPICanMoveExplicitIssues } from "./runnerActionGateDelegatedPICanMoveExplicitIssues.cases.ts";
import { registerDelegatedAuthorizationDoesNotAutoExecute } from "./runnerActionGateDelegatedAuthorizationDoesNotAutoExecute.cases.ts";



describe("PI runner action gate", () => {
  registerDelegatedModeOnlyAutoExecutesActions();
  registerAllIMRunnerChatSourcesAuthorize();
  registerDelegatedPICanMoveExplicitIssues();
  registerDelegatedAuthorizationDoesNotAutoExecute();
});
