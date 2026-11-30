import { describe } from "bun:test";

import { registerCreatesOneGatedPIActionFor } from "./guardianDecisionActionsCreatesOneGatedPIActionFor.cases.ts";
import { registerLetsRecoveryGateDenyExhaustedBudget } from "./guardianDecisionActionsLetsRecoveryGateDenyExhaustedBudget.cases.ts";



describe("PI Guardian decision action outlet", () => {
  registerCreatesOneGatedPIActionFor();
  registerLetsRecoveryGateDenyExhaustedBudget();
});
