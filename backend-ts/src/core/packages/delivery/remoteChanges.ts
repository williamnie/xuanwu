import type { ChangeStart } from "../node/deliveryChangeWire.ts";
import type { ChangeAuthor, ChangeFacts, ChangeLimit, ChangeTarget, OriginalSessionGuard } from "./changeTypes.ts";
import type { ReviewLink } from "./reviewTypes.ts";
import { factsKey } from "./changeEvidence.ts";

export function editStart(link: ReviewLink, target: ChangeTarget, args: Record<string, unknown>, before: ChangeFacts,
  limit: ChangeLimit, gateRef: string, task: string, author?: ChangeAuthor, originalSession?: OriginalSessionGuard): ChangeStart {
  const word = (key: string) => typeof args[key] === "string" ? args[key] : undefined;
  const speed = args.speed === "fast" || args.speed === "standard" ? args.speed : undefined;
  return { v: 1, link, cwd: target.cwd, beforeKey: factsKey(before), task, limit, gateRef, expiresAt: Date.now() + 45_000,
    block: [], options: { agent: word("agent"), model: word("model"), effort: word("effort"), speed },
    ...(author ? { author } : {}), ...(originalSession ? { originalSession } : {}) };
}
