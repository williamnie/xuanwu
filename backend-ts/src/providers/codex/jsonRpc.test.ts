import { describe } from "bun:test";

import { registerUsesA90SecondAppServer } from "./jsonRpcUsesA90SecondAppServer.cases.ts";
import { registerRoutesGrayCurrentWorkspaceCommandsThrough } from "./jsonRpcRoutesGrayCurrentWorkspaceCommandsThrough.cases.ts";
import { registerNormalizesAppServerNotificationEventsFrom } from "./jsonRpcNormalizesAppServerNotificationEventsFrom.cases.ts";



describe("Codex stdio JSON-RPC transport", () => {
  registerUsesA90SecondAppServer();
  registerRoutesGrayCurrentWorkspaceCommandsThrough();
  registerNormalizesAppServerNotificationEventsFrom();
});
