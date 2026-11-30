import { describe } from "bun:test";

import { registerPromptFreeDiscoveryKeepsInputOpen } from "./sdkFacadePromptFreeDiscoveryKeepsInputOpen.cases.ts";
import { registerProcessErrorsPreserveStructuredClassCode } from "./sdkFacadeProcessErrorsPreserveStructuredClassCode.cases.ts";



describe("Qoder Q2 real facade with offline fake streams", () => {
  registerPromptFreeDiscoveryKeepsInputOpen();
  registerProcessErrorsPreserveStructuredClassCode();
});
