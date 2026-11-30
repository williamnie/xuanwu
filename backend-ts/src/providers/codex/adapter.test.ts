import { describe } from "bun:test";

import { registerInitializesAndExposesAppServerVersion } from "./adapterInitializesAndExposesAppServerVersion.cases.ts";
import { registerReadsLightweightThreadMetadataAndPaginates } from "./adapterReadsLightweightThreadMetadataAndPaginates.cases.ts";



describe("Codex adapter RPC methods", () => {
  registerInitializesAndExposesAppServerVersion();
  registerReadsLightweightThreadMetadataAndPaginates();
});
