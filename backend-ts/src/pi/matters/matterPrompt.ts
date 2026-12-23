/** 发给事项会话的输入：由程序按数据库里的事实组装（ADR-XW-0104），不靠模型自己转述。 */
import type { RunnerDatabase } from "../../db/database.ts";
import { getPiAction } from "../../db/repositories/pi.ts";
import { formatUntrustedContent } from "../../security/promptInjectionDefense.ts";
import { actionReturnFacts } from "../actions/actionReturns.ts";
import { predraftedCompletionReply } from "../issues/completionReply.ts";
import { heldFingerprint } from "./matterHeldAcceptance.ts";
import { MATTER_ACTION_RESULT_EVENT } from "./matterActionResults.ts";
import type { MatterEvent, MatterView } from "./matterStore.ts";

/** 叫醒这件事的会话时说的话：现在的事实，加上它还没看过的变化。第一次和以后每一次都是同一段会话里的下一条消息。 */
export function matterPrompt(db: RunnerDatabase, view: MatterView, events: MatterEvent[], resumed: boolean): string {
  return [
    resumed
      ? "这件事有了新变化（主人没有在跟你说话）。接着你上面已经做的往下办，不用从头再来；下面的事实以这一次的为准。"
      : "这是一件交给你办的事（主人没有在跟你说话）。这段会话只办这一件，以后有新消息、批准结果都会接着发到这里。",
    "按系统提示词里「管事」的规则办，用工具做出决定；只回文字主人看不到，等于没处理。需要更多事实先查。",
    "要在电脑上查或做的用 host_shell，你手上就有；觉得缺工具时先 capability_search 查一遍，别直接说没有工具、让主人自己来。",
    "需要主人批准的动作提交后会立即返回「等批准」：那就停在这里结束回合，不要重复提交；主人批了、拒了、改了，都会带着结果叫醒你。",
    "",
    matterSection(db, view, events)
  ].join("\n");
}

/** 回合结束了，但既没有决定，也没有在等主人批准：在同一段会话里提醒一次。 */
export const MATTER_NUDGE = "你结束了回合，但没有用工具对这件事做出决定，主人什么也没看到。现在接着办：能办完就办完并用 matter_deliver 交代结果（做完了再 matter_close）；办不下去就用 matter_ask_user 说清卡在哪、要主人做什么。";

function matterSection(db: RunnerDatabase, view: MatterView, events: MatterEvent[]): string {
  const lines = [`## Matter ${view.id}: ${view.title}`, `status: ${view.status}; project: ${view.project_id || "(none)"}; redispatches used: ${view.redispatch_count}`];
  for (const intent of view.intents) {
    lines.push(`intent (${intent.kind}, from ${intent.requester}):`, formatUntrustedContent({ ref: intent.source_ref, text: intent.raw_quote }, "external_message"));
    if (intent.done_criteria.length > 0) lines.push(`derived done criteria: ${intent.done_criteria.join("; ")}`);
  }
  if (view.intents.length === 0) lines.push("intent: (no recorded words; judge from the linked facts and be conservative)");
  for (const link of view.links) lines.push(`- ${link.role} ${link.entity_type}:${link.entity_id}${link.stale_at ? " [STALE draft]" : ""}${linkFacts(db, link.entity_type, link.entity_id)}`);
  const replies = view.events.filter((event) => event.kind === "owner_replied").slice(-3);
  if (replies.length > 0) {
    lines.push("the owner already replied in the chat themselves (read back from the chat, so these were really sent; do not ask whether they were, and do not say there is no proof):");
    for (const reply of replies) lines.push(formatUntrustedContent({ at: reply.created_at, text: reply.payload.text }, "external_message"));
  }
  lines.push("changes since last decision:");
  for (const event of events) lines.push(formatUntrustedContent({ event: event.id, kind: event.kind, at: event.created_at, ...event.payload, ...eventFacts(db, event) }, "tool_output"));
  return lines.join("\n");
}

/** 这件事里正在等结论、且已写好预起草回复的 issue。 */
export function heldPredrafts(db: RunnerDatabase, view: MatterView): Array<{ issueId: number; fingerprint: string }> {
  return view.links.flatMap((link) => {
    if (link.entity_type !== "issue") return [];
    const issueId = Number(link.entity_id);
    const fingerprint = Number.isSafeInteger(issueId) ? heldFingerprint(db, issueId) : null;
    return fingerprint && predraftedCompletionReply(db, issueId, fingerprint) ? [{ issueId, fingerprint }] : [];
  });
}

/** 主人批准过的动作：事件里只记是哪个动作，结果现取，模型看到的就是执行记录。 */
function eventFacts(db: RunnerDatabase, event: MatterEvent): Record<string, unknown> {
  if (event.kind !== MATTER_ACTION_RESULT_EVENT) return {};
  const action = getPiAction(db, String(event.payload.action_id ?? ""));
  return action ? actionReturnFacts(action) : {};
}

function linkFacts(db: RunnerDatabase, type: string, id: string): string {
  if (type === "issue") {
    const issue = db.sqlite.query<{ title: string; status: string }, [number]>("select title, status from issues where id = ?").get(Number(id));
    if (!issue) return "";
    const fingerprint = heldFingerprint(db, Number(id));
    const predraft = fingerprint ? predraftedCompletionReply(db, Number(id), fingerprint) : null;
    // 预起草只是正文，大脑放行（issue 完成）后才建成回复卡给主人；打回重做则作废。
    const reply = predraft ? `; pre-drafted reply to the requester (becomes a reply card for the owner once you accept this issue; mention it in your delivery message): ${JSON.stringify(predraft.slice(0, 400))}` : "";
    return ` — #${id} ${issue.status}: ${issue.title}${reply}`;
  }
  if (type === "pi_action_proposal") {
    const row = db.sqlite.query<{ status: string; resolution: string; decided_by: string; actions_json: string }, [string]>(
      "select status, resolution, decided_by, actions_json from pi_action_proposals where id = ?").get(id);
    if (!row) return "";
    const draft = draftText(row.actions_json);
    const sendState = row.status === "approved" ? replySendState(row.actions_json) : null;
    // 只写 rejected 分不清是主人否掉的还是过期的；主人否掉的（corrected）明说，别再自己去做。
    // 回复草稿主人已批准：按执行结果说清楚是已交给发送、还在等发送，还是没发出去；不要把“批准”当成“已发送”。
    const verdict = sendState ? replySendVerdict(sendState)
      : row.resolution === "corrected" && row.decided_by.startsWith("user:") ? " — declined by the owner; do not redo it yourself"
      : row.resolution ? ` (${row.resolution})` : "";
    return ` — proposal ${row.status}${verdict}${draft ? `; draft: ${JSON.stringify(draft.slice(0, 400))}` : ""}`;
  }
  if (type === "im_reply_draft") {
    const row = db.sqlite.query<{ status: string; content: string }, [number]>("select status, content from im_reply_drafts where id = ?").get(Number(id));
    if (!row) return "";
    const outbox = row.status === "approved" ? db.sqlite.query<{ status: string }, [number]>(
      "select status from sync_outbox where reply_draft_id = ? order by id desc limit 1").get(Number(id)) : null;
    const verdict = row.status !== "approved" ? ""
      : outbox?.status === "failed" ? " — approved by the owner but sending failed; it has not reached the recipient"
      : outbox?.status === "sent" ? " — approved and sent by the owner; no longer pending confirmation"
      : outbox?.status === "unknown" ? " — approved by the owner but delivery is unconfirmed; do not claim it reached the recipient"
      : " — approved by the owner and queued for sending; no longer pending confirmation";
    return ` — im_reply_draft ${row.status}${verdict}${row.content ? `; draft: ${JSON.stringify(row.content.slice(0, 400))}` : ""}`;
  }
  return "";
}

type ReplySendState = { status: string; error: string };

/** 已批准提案里回复动作的执行结果；不是回复提案则 null。 */
function replySendState(actionsJson: string): ReplySendState | null {
  try {
    const actions = JSON.parse(actionsJson) as Array<{ type?: string; execution_status?: unknown; error?: unknown }>;
    const reply = actions.find((action) => action.type?.startsWith("message.reply"));
    if (!reply) return null;
    return { status: typeof reply.execution_status === "string" ? reply.execution_status : "", error: typeof reply.error === "string" ? reply.error : "" };
  } catch { return null; }
}

function replySendVerdict(state: ReplySendState): string {
  if (state.status === "completed") return " — approved by the owner and handed off for sending; no longer pending confirmation";
  if (state.status === "pending" || state.status === "executing") return " — approved by the owner; sending is still in progress or awaiting the owner's final confirmation, not confirmed sent yet";
  if (!state.status) return " — approved by the owner; send result not recorded, do not claim it reached the recipient";
  return ` — approved by the owner but NOT sent${state.error ? ` (${state.error.slice(0, 200)})` : ""}; it has not reached the recipient`;
}

function draftText(actionsJson: string): string {
  try {
    const actions = JSON.parse(actionsJson) as Array<{ type?: string; payload?: { draft?: unknown } }>;
    const draft = actions.find((action) => action.type?.startsWith("message.reply"))?.payload?.draft;
    return typeof draft === "string" ? draft : "";
  } catch { return ""; }
}
