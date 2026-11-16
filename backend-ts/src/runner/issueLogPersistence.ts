export { ISSUE_LOG_DELTA_ROWS_PER_METHOD } from "./issueLogPersistence.model.ts";
export { ISSUE_LOG_SAMPLE_ROWS_PER_METHOD } from "./issueLogPersistence.model.ts";
export { ISSUE_LOG_LIFECYCLE_ROWS_PER_TYPE } from "./issueLogPersistence.model.ts";
export { ISSUE_LOG_PROTECTED_ROWS_PER_METHOD } from "./issueLogPersistence.model.ts";
export { ISSUE_LOG_BUDGET_MARKER_METHOD } from "./issueLogPersistence.model.ts";
export { TOOL_OBSERVATION_SCHEMA_VERSION } from "./issueLogPersistence.model.ts";
export { RUN_COST_OBSERVATION_SCHEMA_VERSION } from "./issueLogPersistence.model.ts";
export type { IssueLogMode } from "./issueLogPersistence.model.ts";
import type { ProviderEvent } from "../providers/types.ts";
import type { EventWriter, IssueLogMode, IssueLogPersistence } from "./issueLogPersistence.model.ts";
import { createIssueLogPersistence as legacyPersistence } from "./issueLogPersistence.buffer.ts";
import { codexFactEvent } from "./issueLogPersistence.facts.ts";

/** Keep the legacy observation projection in memory while persisting only Codex facts. */
export function createIssueLogPersistence(write: EventWriter, options: {
  mode?: IssueLogMode;
  onObservation?: EventWriter;
  preserveLegacyCodex?: () => boolean;
} = {}): IssueLogPersistence {
  const debug = process.env.XUANWU_RUN_LOG_DEBUG === "1";
  let cost: ProviderEvent | undefined;
  const legacy = legacyPersistence(event => {
    options.onObservation?.(event);
    if (event.provider !== "codex" || (!debug && options.preserveLegacyCodex?.())) write(event);
  }, options);
  const diagnostic = debug ? legacyPersistence(write, { mode: "debug" }) : undefined;
  const flushCost = () => {
    if (cost) write(cost);
    cost = undefined;
  };
  return {
    push(event) {
      legacy.push(event);
      if (event.provider !== "codex") return;
      if (diagnostic) { diagnostic.push(event); return; }
      if (options.preserveLegacyCodex?.()) return;
      const fact = codexFactEvent(event);
      if (!fact) return;
      if (fact.runEvent?.cost && !fact.runEvent.terminal) { cost = structuredClone(fact); return; }
      flushCost();
      write(fact);
    },
    flush() { legacy.flush(); diagnostic?.flush(); flushCost(); }
  };
}
