import { describe } from "bun:test";
import { createTestFixture } from "./piMemoryApi.testFixture.ts";
import { registerDiagnosticsRequireHttpAuthenticationAndCases } from "./piMemoryApi.cases-diagnostics-require-http-authentication-and.ts";
import { registerCreatesActiveMemoryAndUpdatesCases } from "./piMemoryApi.cases-creates-active-memory-and-updates.ts";
import { registerMemoryCategoryCases } from "./piMemoryApi.cases-category.ts";
import { registerMemoryConfirmRejectCases } from "./piMemoryApi.cases-confirm-reject.ts";
import { registerMemoryPageImportCases } from "./piMemoryApi.cases-page-import.ts";

const fixture = createTestFixture();

describe("Bun PI reusable memory API", () => {
  registerDiagnosticsRequireHttpAuthenticationAndCases(fixture);
  registerCreatesActiveMemoryAndUpdatesCases(fixture);
  registerMemoryCategoryCases(fixture);
  registerMemoryConfirmRejectCases(fixture);
  registerMemoryPageImportCases(fixture);
});
