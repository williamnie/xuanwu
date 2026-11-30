import { describe } from "bun:test";

import { registerRunProjectsInitImmediatelyAndThe } from "./providerRunProjectsInitImmediatelyAndThe.cases.ts";
import { registerManifestCapabilitiesMatchTheImplementedProvider } from "./providerManifestCapabilitiesMatchTheImplementedProvider.cases.ts";
import { registerLiveModelDiscoveryExposesOnlyQoder } from "./providerLiveModelDiscoveryExposesOnlyQoder.cases.ts";
import { registerMetadataOnlyReadsSkipEverySDK } from "./providerMetadataOnlyReadsSkipEverySDK.cases.ts";



describe("Qoder Q2 executor lifecycle", () => {
  registerRunProjectsInitImmediatelyAndThe();
});

describe("Qoder Q2 factory conformance", () => {
  registerManifestCapabilitiesMatchTheImplementedProvider();
});

describe("Qoder Q5 models and usage", () => {
  registerLiveModelDiscoveryExposesOnlyQoder();
});

describe("Qoder Q3 Sessions", () => {
  registerMetadataOnlyReadsSkipEverySDK();
});
