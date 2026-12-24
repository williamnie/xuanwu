/**
 * 汇报发给主人之前再看一眼（ADR-XW-0104 §7）：打不开的东西由程序补问；停在半路、少问一句的，由一次小判断补上。
 * 小判断看得到当初要的是什么、后来怎么改的、验收怎么说的（都截短、去掉密钥），结论还要过 matterDeliveryScope.ts 的核对。
 * 判断失败、超时或没配模型都照原文发，不拦消息。
 */
import type { RunnerDatabase } from "../../db/database.ts";
import { redactSensitiveText } from "../../util/redact.ts";
import { cleanString, errorMessage } from "../../util/values.ts";
import { brainModelConfigured, createBrainModel } from "../brain/brainModel.ts";
import type { TriageModel } from "../inbox/triageRunner.ts";
import type { DeliveryCheckInput, RequestLine } from "./matterDeliveryScope.ts";
import { ISSUE_FAILED_EVENT, ISSUE_NEEDS_OWNER_EVENT } from "./matterIssueEvents.ts";
import { asksOwner, lookupQuestion } from "./matterLookups.ts";
import { DELIVERY_CHECK_SYSTEM, deliveryCheckInput, parseDeliveryCheck } from "./matterQuestionPrompts.ts";
import { readMatterView, type MatterEvent, type MatterIntent } from "./matterStore.ts";
import { MATTER_AMENDED_EVENT } from "./ownerMatterTools.ts";

const TIMEOUT_MS = 30_000;
const FACT_KINDS = new Set(["new_message", "owner_replied", "owner_progress"]);
/** 最近一次执行怎么样了；后面又改过要求、又派了活的，之前的验收说的就不是现在这件事。 */
const PROGRESS_KINDS = new Set(["issue_accepted", ISSUE_FAILED_EVENT, ISSUE_NEEDS_OWNER_EVENT, "redispatched", "owner_dispatched", MATTER_AMENDED_EVENT]);
const LATEST_REQUESTS = 5;
const REQUEST_MAX = 500;

export type DeliveryQuestion = { question: string; askedRefs: string[] };

/** 这条汇报末尾要补问主人的一句；不用补时 question 为空。 */
export async function questionForDelivery(db: RunnerDatabase, matterId: number, text: string, injected?: TriageModel): Promise<DeliveryQuestion> {
  const lookup = lookupQuestion(db, matterId, text);
  if (lookup.question || asksOwner(text) || !text.trim()) return { question: lookup.question, askedRefs: lookup.refs };
  return { question: await checkDelivery(db, matterId, text, injected), askedRefs: lookup.refs };
}

async function checkDelivery(db: RunnerDatabase, matterId: number, text: string, injected?: TriageModel): Promise<string> {
  if (!injected && !brainModelConfigured(db, "matter_delivery_check")) return "";
  try {
    const input = checkInput(db, matterId, text);
    const userPrompt = deliveryCheckInput(input);
    const model = injected ?? createBrainModel(db, "matter_delivery_check", { maxTokens: 2_000, timeoutMs: TIMEOUT_MS, maxRetries: 0, reasoning: "medium" });
    const { output } = await model({
      systemPrompt: DELIVERY_CHECK_SYSTEM, userPrompt,
      schema: {}, schemaId: "matter_delivery_check.v2", attempt: 1, signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const question = parseDeliveryCheck(output, input);
    // 判断期间主人可能改口，或已有新的验收结论。旧问题不发，也不为此再调一次模型。
    if (question && deliveryCheckInput(checkInput(db, matterId, text)) !== userPrompt) return "";
    return question;
  } catch (error) {
    console.warn("[matters] delivery check failed, sending as written:", errorMessage(error));
    return "";
  }
}

function checkInput(db: RunnerDatabase, matterId: number, text: string): DeliveryCheckInput {
  const view = readMatterView(db, matterId);
  const events = view?.events ?? [];
  return {
    message: redactSensitiveText(text),
    facts: events.filter((event) => FACT_KINDS.has(event.kind)).slice(-4).map((event) => `${event.kind}: ${excerpt(event.payload.text, 400)}`),
    requests: requestLines(view?.intents ?? []),
    latestResult: latestResult(events)
  };
}

/** 保留原始要求和主人最后一次修改，其余位置留给最近的原话。 */
function requestLines(intents: MatterIntent[]): RequestLine[] {
  const recent = intents.slice(-LATEST_REQUESTS);
  const amendment = intents.filter((intent) => intent.kind === "owner_amendment").at(-1);
  if (amendment && amendment !== intents[0] && !recent.includes(amendment)) recent[0] = amendment;
  if (intents.length > LATEST_REQUESTS) recent.unshift(intents[0]!);
  return recent
    .map((intent) => ({ by: intent.requester === "owner" ? "owner" : "requester", text: excerpt(intent.raw_quote, REQUEST_MAX) }));
}

function latestResult(events: MatterEvent[]): DeliveryCheckInput["latestResult"] {
  const last = events.filter((event) => PROGRESS_KINDS.has(event.kind)).at(-1);
  if (last?.kind === "issue_accepted") return { outcome: "accepted", summary: excerpt(last.payload.result_summary, REQUEST_MAX) };
  if (last?.kind === ISSUE_FAILED_EVENT) return { outcome: "failed", summary: excerpt(last.payload.reason, REQUEST_MAX) };
  return null;
}

/** 先去密钥再截，免得截断的半个密钥认不出来；长的留头留尾。 */
function excerpt(value: unknown, max: number): string {
  const line = redactSensitiveText(cleanString(value));
  const tail = Math.floor(max / 3);
  return line.length > max ? `${line.slice(0, max - tail - 1)}…${line.slice(-tail)}` : line;
}
