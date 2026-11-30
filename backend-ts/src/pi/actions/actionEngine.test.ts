import { describe } from "bun:test";


import { registerClassifiesSafeConfirmRequiredAndHigh } from "./actionEngineClassifiesSafeConfirmRequiredAndHigh.cases.ts";
import { registerManualModeStillExecutesTrustedRead } from "./actionEngineManualModeStillExecutesTrustedRead.cases.ts";



describe("PI action engine risk classifier", () => {
  registerClassifiesSafeConfirmRequiredAndHigh();
  registerManualModeStillExecutesTrustedRead();
});
