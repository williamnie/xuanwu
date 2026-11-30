import { describe } from "bun:test";

import { registerARecoveryDigestCarriesTheVerified } from "./guardianMissedIntentSweepARecoveryDigestCarriesTheVerified.cases.ts";
import { registerDoesNotConsumeDirectFeishuRetries } from "./guardianMissedIntentSweepDoesNotConsumeDirectFeishuRetries.cases.ts";



describe("PI Guardian missed intent sweep", () => {
  registerARecoveryDigestCarriesTheVerified();
  registerDoesNotConsumeDirectFeishuRetries();
});
