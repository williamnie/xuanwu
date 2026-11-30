import { describe } from "bun:test";

import { registerDetectsOldReadyDigestsWithoutActive } from "./guardianWatchdogDetectsOldReadyDigestsWithoutActive.cases.ts";
import { registerRetriesUnacknowledgedSentUrgentAlertsWith } from "./guardianWatchdogRetriesUnacknowledgedSentUrgentAlertsWith.cases.ts";
import { registerIgnoresUnroutableLifecycleIntentsWhenChecking } from "./guardianWatchdogIgnoresUnroutableLifecycleIntentsWhenChecking.cases.ts";



describe("PI Guardian watchdog detector", () => {
  registerDetectsOldReadyDigestsWithoutActive();
  registerRetriesUnacknowledgedSentUrgentAlertsWith();
  registerIgnoresUnroutableLifecycleIntentsWhenChecking();
});
