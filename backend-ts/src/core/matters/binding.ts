import type { AnswerBinding, DeliveryFact, DeliveryTarget, Fact, Obligation, ReplyBinding } from "./contracts.ts";
import { confirmed, reference } from "./decisions/evidence.ts";

export function matchesTarget(f: DeliveryFact, target?: DeliveryTarget) {
  return !target || target.environment === f.environment && !!target.environment.trim()
    && (target.project === undefined || target.project === f.project)
    && (target.commit === undefined || target.commit === f.commit)
    && (target.attemptRef === undefined || target.attemptRef === f.attemptRef);
}

export function belongs(binding: ReplyBinding | AnswerBinding, o: Obligation, rev: number, facts: readonly Fact[]) {
  if (!binding || binding.purpose !== "notify" || binding.rev !== rev || binding.obligationId !== o.id
    || !binding.request || reference(binding.request) !== reference(o.request) || !binding.delivery
    || !o.evidence.some(e => reference(e) === reference(binding.delivery))) return false;
  const delivery = facts.find(f => reference(f) === reference(binding.delivery));
  if (delivery?.kind !== "delivery" || delivery.rev !== rev || delivery.unavailable || !confirmed(delivery)
    || delivery.attemptRef !== binding.attemptRef || !matchesTarget(delivery, o.target)) return false;
  return !facts.some(f => f.kind === "delivery" && f.rev === rev && f.source === delivery.source
    && f.accountKey === delivery.accountKey && f.attemptRef === delivery.attemptRef && f.occurredAt >= delivery.occurredAt
    && reference(f) !== reference(delivery));
}
