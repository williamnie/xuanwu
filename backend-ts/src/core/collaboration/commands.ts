import type { Core } from "../core.ts";
import { requestOf, terminal, type ChangeRow, type EditReceipt } from "../packages/delivery/changeRow.ts";
import { sameRepository } from "../packages/delivery/changeEvidence.ts";
import { reportFacts } from "../packages/delivery/reportFacts.ts";
import { subjectVersion } from "../subjects.ts";
import { Refused, type Turn } from "../turn.ts";
import { type Command, type Purpose, type Reply, checked, isCommand, unknown, unsent } from "./wire.ts";
export type { Collaborate } from "./wire.ts";

const get = (core: Core, job: number) => core.store.get<ChangeRow>("select * from deliveries where kind='change' and job_id=?", job);
const holdKey = (job: number) => "business-hold:J" + job;
function hold(core: Core, job: number) {
  return core.store.get<{ status: string }>("select status from journal where kind='mark' and text=? order by id desc limit 1", holdKey(job))?.status;
}

export function businessHeld(core: Core, job: number): boolean {
  const current = hold(core, job);
  return !!current && current !== "released";
}

interface Entry {
  command: Command;
  source: number[];
  owner: boolean;
  receipt?: Reply;
}
function entry(core: Core, id: string) {
  const saved = core.store.get<{ status: string }>("select status from journal where kind='mark' and text=? order by id desc limit 1", "business-command:" + id);
  return saved && JSON.parse(saved.status) as Entry;
}
function record(core: Core, item: Entry, turn: Turn) {
  core.journal.add("mark", { turn: turn.id, text: "business-command:" + item.command.id, status: JSON.stringify(item) });
}

function activeEffect(core: Core, row: ChangeRow) {
  if (!core.effects || row.phase !== "ready") return;
  const found = core.store.all<{ ref: string }>(`select json_extract(plan_json,'$.nodeJobRef') ref from delivery_effects
    where delivery_id=? and rev=? and candidate_id=? and state in ('dispatching','verifying','unclear')
      and json_extract(plan_json,'$.attemptId')=? and json_extract(plan_json,'$.nodeId')=? limit 2`,
    row.delivery_id, row.rev, row.candidate_id, row.attempt_id, requestOf(row).target.nodeId);
  return found.length === 1 ? found[0].ref : undefined;
}

function describe(core: Core, row: ChangeRow, item: Entry) {
  const { command, receipt } = item, ref = command.link.jobRef;
  const action = { pause: "暂停", cancel: "取消", assess: "只读评估" }[command.purpose];
  if (row.phase === "preparing") return ref + " 尚未开工，已暂缓本次派发";
  if (row.phase !== "editing" && row.phase !== "unknown" && !activeEffect(core, row)) {
    const result = core.store.get<{ receipt_json: string | null }>("select receipt_json from delivery_attempts where attempt_id=?", row.attempt_id);
    const report = JSON.parse(result?.receipt_json ?? "{}") as Partial<EditReceipt>;
    if (command.purpose === "assess") return ref + " 原会话已结束，评估结果需要核实，不会另派或扩大授权";
    return ref + (report.said ? " 原执行者本轮已回信" : " 当前没有确认在跑的原会话") +
      "，后续操作已暂缓。CI 和上线情况需要单独核实";
  }
  if (receipt?.state === "accepted") return ref + " " + action + "要求已送达，等待执行者反馈。仍需核实 CI 和实际环境";
  if (receipt?.state === "undelivered") return ref + " " + action + "要求未送达，原任务仍可能继续。请在原会话核实，未强制中断";
  return ref + " " + action + "要求已登记，尚未确认送达，原任务仍可能继续。请核对原执行机，未强制中断";
}

export function businessStatus(core: Core, job: number): string | undefined {
  const id = hold(core, job);
  if (!id || id === "released") return;
  const item = entry(core, id), row = get(core, job);
  return item && row && row.attempt_id === item.command.link.attemptId ? describe(core, row, item) : "已要求暂停，原任务状态未确认";
}

function owner(turn: Turn) {
  return turn.from === "owner" && !turn.job && !turn.void && turn.mails.length > 0 && turn.mails.every(mail => mail.who === "owner");
}
async function deliver(core: Core, command: Command) {
  const transport = core.options.changes;
  if (!transport?.collaborate) return unsent(command);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const receipt = await Promise.race([
      transport.collaborate(command),
      new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 4500); }),
    ]);
    return checked(command, receipt);
  } catch { return unknown(command); }
  finally { clearTimeout(timer); }
}

function revoke(core: Core, row: ChangeRow) {
  const ids = new Set(core.store.all<{ id: number }>(`select id from grants where action in ('job_code','job_code_look')
    and state in ('counting','card','waiting','agreed') and json_extract(args,'$.continue')=?`, "J" + row.job_id).map(one => one.id));
  if (core.effects) for (const effect of core.store.all<{ action_id: number }>(
    "select action_id from delivery_effects where delivery_id=? and state in ('planned','authorized')", row.delivery_id)) ids.add(effect.action_id);
  for (const id of ids) core.gate.cancel(id, "原任务已要求暂停，请按最新范围重新确认");
}

/** 先同步封住后续动作，再在事务外联系正在执行的那一轮。运输回执不能证明已取消 CI 或已停止。 */
export async function businessPause(core: Core, job: number, turn: Turn, purpose: Purpose = "pause", branch?: string): Promise<string> {
  const byOwner = owner(turn);
  if (turn.void || turn.job || !byOwner && (purpose === "cancel" || !core.requester.matches(job, turn)))
    throw new Refused("只有主人或原请求人在原会话里才能暂缓，取消只能由主人提出");
  const row = core.changes && get(core, job);
  if (!row) throw new Refused("找不到这次原任务，请核对 J 编号");
  const { target } = requestOf(row), source = turn.mails.map(m => m.id);
  const effect = activeEffect(core, row);
  const link = { nodeId: target.nodeId, deliveryId: row.delivery_id, rev: row.rev, attemptId: row.attempt_id, jobRef: effect ?? "J" + job };
  const id = subjectVersion([job, row.attempt_id, source, purpose, branch]);
  const command: Command = { v: 1, link, id, purpose, ...(branch !== undefined ? { branch } : {}) };
  if (!isCommand(command) || branch && !turn.mails.some(m => m.body.includes(branch))) throw new Refused("没有核对到本次要评估的分支");
  const old = entry(core, id);
  if (terminal(row.phase) && purpose === "assess") {
    if (!old) record(core, { command, source, owner: byOwner }, turn);
    return "J" + job + " 原轮次已结束，新增范围要单独确认，不重发原版本。" + await reportFacts(core, link.jobRef);
  }
  if (purpose === "assess" && (row.phase !== "editing" || businessHeld(core, job)))
    throw new Refused("原任务不在可插话的状态，不能扩大原授权或另开会话");
  const item: Entry = old ?? { command, source, owner: byOwner };
  if (!old) {
    core.store.tx(() => {
      record(core, item, turn);
      if (purpose !== "assess") {
        core.journal.add("mark", { turn: turn.id, text: holdKey(job), status: id });
        revoke(core, row);
      }
    });
    if (purpose !== "assess") core.changes!.holdIdle(job);
    core.changed();
    if (row.phase === "editing" || row.phase === "unknown" || effect) {
      item.receipt = await deliver(core, command);
      if (core.dead) return "重新连接后请先查原任务，送达情况未确认";
      record(core, item, turn);
      core.changed();
    }
  }
  const current = get(core, job);
  if (!current || current.attempt_id !== row.attempt_id) return "原任务已变化，请先核对当前轮次";
  if (purpose !== "assess" && hold(core, job) !== id) return businessStatus(core, job) ?? "旧暂停请求已经处理，未再次执行";
  const text = describe(core, current, item);
  return current.candidate_id ? text + "。" + await reportFacts(core, "J" + job) : text;
}

/** 恢复必须来自暂停之后的主人原话。只认明确指向的活、原卡或唯一待办，不从当前项目猜。 */
function asksToResume(core: Core, row: ChangeRow, turn: Turn, item: Entry) {
  if (turn.mails.length !== 1) return false;
  const [mail] = turn.mails;
  const input = requestOf(row), words = mail.body.trim();
  if (mail.id <= Math.max(...item.source) || !core.store.get("select id from inbox where id=? and who='owner' and body=?", mail.id, mail.body)) return false;
  const target = /(?:^|(?<=[^a-z0-9]))([jt]|issue\s*#?|#)\s*(\d+)(?![a-z0-9])/gi;
  const refs = [...words.matchAll(target)];
  const direct = words.replace(target, "").replace(/[\s，,。!！]/g, "");
  if (refs.length > 1 || !/^(?:我确认|同意|确认|请|改好了)?(?:现在|可以|马上)?(?:继续|恢复|解除暂停|解除暂缓|resume)(?:执行|工作|处理|开工|做|任务|推进)?(?:了|吧)?$/i.test(direct)) return false;
  const label = refs[0]?.[1]?.toLowerCase(), id = Number(refs[0]?.[2]);
  if (label === "j") return id === row.job_id;
  if (label && label !== "t") {
    if (input.issue?.id !== id) return false;
    const current = core.each(pack => pack.subjectIssues?.()).flat().filter(card => card?.id === id && card.rev === input.issue?.rev);
    return current.length === 1 && current[0]?.job === "J" + row.job_id;
  }
  const todo = label === "t" ? id : turn.todo;
  if (!todo || todo !== input.from.todo) return false;
  const matches = core.store.all<{ job_id: number }>(
    "select job_id from deliveries where kind='change' and json_extract(request_json,'$.from.todo')=?", todo)
    .filter(other => businessHeld(core, other.job_id));
  return matches.length === 1 && matches[0].job_id === row.job_id;
}

/** 只解除本次业务暂缓。原批准不复活，续接仍须由 Gate 按新范围过关，不能自动接着发布。 */
export async function businessResume(core: Core, job: number, turn: Turn): Promise<string> {
  if (!owner(turn)) throw new Refused("只有主人明确要求才能恢复");
  const id = hold(core, job), item = id && entry(core, id);
  let row = core.changes && get(core, job);
  if (!id || !item || !row || row.attempt_id !== item.command.link.attemptId || row.rev !== item.command.link.rev ||
      !asksToResume(core, row, turn, item)) throw new Refused("请核对最新的暂停记录，再由主人明确恢复");
  if (["checking", "ready"].includes(row.phase) && !core.effects?.activeFor(row.delivery_id).length) {
    core.changes!.holdIdle(job);
    row = get(core, job);
  }
  if (!row || !terminal(row.phase) || core.effects?.activeFor(row.delivery_id).length)
    throw new Refused("原任务或外发结果还没核清，不能恢复或另派");
  const view = core.changes!.forJob(job)!, request = requestOf(row);
  const seen = await core.options.changes!.changeHandover(request.target);
  const previous = view.candidate ?? view.before;
  if (!seen.ok || previous && !sameRepository(previous, { ...seen.repository, hasRemote: seen.hasRemote }))
    throw new Refused("没核对上原仓库和分支，保留暂停");
  if (core.dead || turn.void || hold(core, job) !== id || get(core, job)?.version !== row.version || !asksToResume(core, row, turn, item) ||
      core.effects?.activeFor(row.delivery_id).length) throw new Refused("核对期间原任务变了，先保留暂停");
  const changed = previous && previous.head !== seen.repository.head;
  core.journal.add("mark", { turn: turn.id, status: "released", text: holdKey(job) });
  core.changed();
  return "J" + job + " 已解除暂缓。" + (changed ? "提交已变，旧验收不再适用。" : "")
    + (previous ? "续接原会话前按最新范围重新确认，未自动派发或发布。" : "还没开工，需按最新范围重新确认。");
}
