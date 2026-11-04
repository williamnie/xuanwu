/**
 * TD-6 调度：每个调度周期（约 30 秒）跑一次，顺序与朱雀一致——先发到点的简报（简报里已经有攒着的通知和
 * 等你决定的事），再处理下班转上班的补发，最后发新的待决汇总。任何一步失败都不影响调度层其他阶段。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { errorMessage } from "../../util/values.ts";
import { runBriefSchedulerOnce, type BriefWriter } from "../briefs/briefs.ts";
import { flushHeldContactIntents, reconcileContactDeliveries } from "./contactDelivery.ts";
import { runPendingDigestOnce } from "./pendingDigest.ts";
import { resumeDeferredOwnerNotifications } from "./deferredOwnerNotifications.ts";

export type ContactCycleResult = { briefs: string[]; held_flushed: number; pending_digest: string; errors: string[] };

export async function runContactCycleOnce(
  db: RunnerDatabase, options: { now?: Date; write?: BriefWriter } = {}
): Promise<ContactCycleResult> {
  const now = options.now ?? new Date();
  const result: ContactCycleResult = { briefs: [], held_flushed: 0, pending_digest: "skipped", errors: [] };
  try {
    reconcileContactDeliveries(db, now);
  } catch (error) { result.errors.push(`receipts: ${errorMessage(error)}`); }
  try {
    resumeDeferredOwnerNotifications(db, now);
  } catch (error) { result.errors.push(`deferred_notifications: ${errorMessage(error)}`); }
  try {
    result.briefs = (await runBriefSchedulerOnce(db, { now, write: options.write })).sent;
  } catch (error) { result.errors.push(`briefs: ${errorMessage(error)}`); }
  try {
    result.held_flushed = flushHeldContactIntents(db, { now }).informed;
  } catch (error) { result.errors.push(`held_flush: ${errorMessage(error)}`); }
  try {
    result.pending_digest = runPendingDigestOnce(db, { now }).status;
  } catch (error) { result.errors.push(`pending_digest: ${errorMessage(error)}`); }
  for (const error of result.errors) console.warn(`[contact] ${error}`);
  return result;
}
