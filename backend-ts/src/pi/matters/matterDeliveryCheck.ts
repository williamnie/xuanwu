/**
 * 汇报发给主人之前再看一眼（ADR-XW-0104 §7）：打不开的东西由程序补问；停在半路、少问一句的，由一次小判断补上。
 * 判断失败、超时或没配模型都照原文发，不拦消息。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { errorMessage } from "../../util/values.ts";
import { brainModelConfigured, createBrainModel } from "../brain/brainModel.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import { asksOwner, lookupQuestion } from "./matterLookups.ts";
import { DELIVERY_CHECK_SYSTEM, deliveryCheckInput, parseDeliveryCheck } from "./matterQuestionPrompts.ts";
import { readMatterView } from "./matterStore.ts";

const TIMEOUT_MS = 30_000;
const FACT_KINDS = new Set(["new_message", "owner_replied", "owner_progress"]);

export type DeliveryQuestion = { question: string; askedRefs: string[] };

/** 这条汇报末尾要补问主人的一句；不用补时 question 为空。 */
export async function questionForDelivery(db: RunnerDatabase, matterId: number, text: string, injected?: TriageModel): Promise<DeliveryQuestion> {
  const lookup = lookupQuestion(db, matterId, text);
  if (lookup.question || asksOwner(text) || !text.trim()) return { question: lookup.question, askedRefs: lookup.refs };
  return { question: await checkDelivery(db, matterId, text, injected), askedRefs: lookup.refs };
}

async function checkDelivery(db: RunnerDatabase, matterId: number, text: string, injected?: TriageModel): Promise<string> {
  if (!injected && !brainModelConfigured(db, "matter_delivery_check")) return "";
  const facts = (readMatterView(db, matterId)?.events ?? []).filter((event) => FACT_KINDS.has(event.kind)).slice(-4)
    .map((event) => `${event.kind}: ${String(event.payload.text ?? "").slice(0, 400)}`);
  try {
    const model = injected ?? createBrainModel(db, "matter_delivery_check", { maxTokens: 2_000, timeoutMs: TIMEOUT_MS, maxRetries: 0, reasoning: "medium" });
    const { output } = await model({
      systemPrompt: DELIVERY_CHECK_SYSTEM, userPrompt: deliveryCheckInput({ message: text, facts }),
      schema: {}, schemaId: "matter_delivery_check.v1", attempt: 1, signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return parseDeliveryCheck(output);
  } catch (error) {
    console.warn("[matters] delivery check failed, sending as written:", errorMessage(error));
    return "";
  }
}
