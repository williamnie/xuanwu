import { afterEach, describe } from "bun:test";
import { rm } from "node:fs/promises";

import { tempRoots, previousRegistry } from "./mcpToolsTestFixtures.ts";
import { registerExposesMCPRegistryAndRecommendationTools } from "./mcpToolsExposesMCPRegistryAndRecommendationTools.cases.ts";
import { registerNormalizesRealMCPTransportErrorsTimeouts } from "./mcpToolsNormalizesRealMCPTransportErrorsTimeouts.cases.ts";
import { registerExecutesDelegatedReadPermissionMCPResources } from "./mcpToolsExecutesDelegatedReadPermissionMCPResources.cases.ts";

afterEach(async () => {
  if (previousRegistry === undefined) delete Bun.env.XUANWU_MCP_REGISTRY_JSON;
  else Bun.env.XUANWU_MCP_REGISTRY_JSON = previousRegistry;
  while (tempRoots.length > 0) {
    const path = tempRoots.pop();
    if (path) await rm(path, { recursive: true, force: true });
  }
});

describe("PI MCP registry and envelope tools", () => {
  registerExposesMCPRegistryAndRecommendationTools();
  registerNormalizesRealMCPTransportErrorsTimeouts();
  registerExecutesDelegatedReadPermissionMCPResources();
});
