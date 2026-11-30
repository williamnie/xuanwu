import { describe } from "bun:test";

import { registerMetadataOnlyReadsNeverLoadOr } from "./sdkProviderMetadataOnlyReadsNeverLoadOr.cases.ts";
import { registerPreservesUnknownSDKEventsAndMaps } from "./sdkProviderPreservesUnknownSDKEventsAndMaps.cases.ts";



describe("Claude Agent SDK provider", () => {
  registerMetadataOnlyReadsNeverLoadOr();
  registerPreservesUnknownSDKEventsAndMaps();
});
