import { dirname } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";
import { publishInboxChatUpdated } from "../http/pi/piInboxApi.ts";
import { createInboxScheduler } from "../pi/inbox/inboxScheduler.ts";
import { createPiTriageModel, piTriageModelConfigured } from "../pi/inbox/triageModel.ts";
import { createInboxTriageHandler, type TriageModel } from "../pi/inbox/triageRunner.ts";
import { autoTriageEnabled } from "../pi/inbox/triageSettings.ts";

export function startInboxTriageRuntime(db: RunnerDatabase, bus: EventBus, options: {
  model?: TriageModel; modelAvailable?: () => boolean; intervalMs?: number
} = {}) {
  const scheduler = createInboxScheduler(db, {
    triage: createInboxTriageHandler(db, { model: options.model ?? createPiTriageModel(db), dataDir: dirname(db.path) }),
    modelAvailable: options.modelAvailable ?? (() => piTriageModelConfigured(db)),
    autoEnabled: () => autoTriageEnabled(db),
    onChatChanged: id => publishInboxChatUpdated(bus, id, "triage_state")
  });
  scheduler.start(options.intervalMs);
  return async () => {
    scheduler.stop();
    await scheduler.idle();
  };
}
