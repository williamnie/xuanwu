import { describe } from "bun:test";

import { registerLoadsConfirmedProjectGlobalMemoriesAnd } from "./memoryContextLoadsConfirmedProjectGlobalMemoriesAnd.cases.ts";
import { registerExplainsSelectedMemoriesWithProvenanceAnd } from "./memoryContextExplainsSelectedMemoriesWithProvenanceAnd.cases.ts";
import { registerRecallsSynonymsErrorKeywordsAndPaths } from "./memoryContextRecallsSynonymsErrorKeywordsAndPaths.cases.ts";



describe("PI memory prompt context", () => {
  registerLoadsConfirmedProjectGlobalMemoriesAnd();
  registerExplainsSelectedMemoriesWithProvenanceAnd();
});

describe("task-scoped experience retrieval", () => {
  registerRecallsSynonymsErrorKeywordsAndPaths();
});
