import { describe } from "bun:test";

import { registerIssueTurnLLM } from "./providerIssueTurnLLM.cases.ts";
import { registerForwardsLiveCodexAppServerNotifications } from "./providerForwardsLiveCodexAppServerNotifications.cases.ts";
import { registerCreatesManualSessionsAPITurnsResumes } from "./providerCreatesManualSessionsAPITurnsResumes.cases.ts";



describe("Codex executor provider", () => {
  registerIssueTurnLLM();
  registerForwardsLiveCodexAppServerNotifications();
  registerCreatesManualSessionsAPITurnsResumes();
});
