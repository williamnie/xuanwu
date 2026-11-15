import type { RunnerDatabase } from "../db/database.ts";
import { brainModelConfigured, createBrainModel } from "../pi/brain/brainModel.ts";
import { createModelReplyShadowJudge, scanReplyShadows } from "../pi/inbox/replyShadow.ts";
import { neutralize } from "../pi/inbox/triageContext.ts";
import { autoTriageEnabled } from "../pi/inbox/triageSettings.ts";

export function startReplyShadowRuntime(db: RunnerDatabase) {
  const abort = new AbortController();
  let scanning: Promise<unknown> | null = null;
  const timer = setInterval(() => {
    if (scanning || abort.signal.aborted || !autoTriageEnabled(db)) return;
    scanning = Promise.resolve().then(() => {
      const judge = brainModelConfigured(db, "reply_shadow_judge")
        ? createModelReplyShadowJudge(createBrainModel(db, "reply_shadow_judge")) : undefined;
      return scanReplyShadows(db, {
        now: new Date(), signal: abort.signal,
        judge: judge ? (input, signal) => judge({
          purpose: neutralize(input.purpose), draft: neutralize(input.draft), selfReply: neutralize(input.selfReply)
        }, signal) : undefined
      });
    }).catch(error => console.warn("[inbox] reply-shadow scan failed:", error instanceof Error ? error.message : error))
      .finally(() => { scanning = null; });
  }, 5 * 60_000);
  return async () => {
    clearInterval(timer);
    abort.abort();
    await scanning;
  };
}
