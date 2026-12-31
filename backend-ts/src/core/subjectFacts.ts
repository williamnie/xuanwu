import type { AppSubjectRow } from "../app/appSubjectsContract.ts";
import type { Core } from "./core.ts";
import { boundIssue, isStaleQuestion } from "./ownerDecision.ts";
import { announced, deferredDiagnosis } from "./packages/issues/diagnosis.ts";
import type { Reviewed } from "./packages/delivery/reviewLoop.ts";
import type { Cause, Pending } from "./gateRows.ts";
import { unsaid } from "./spoken.ts";
import type { Ask } from "./web/asks.ts";

export type SubjectFact = Omit<AppSubjectRow, "version"> & { basis: unknown; dismissible?: boolean };
type Next = AppSubjectRow["next"];
type Decision = AppSubjectRow["pending"][number];
const todoKey = (id: number) => `todo:${id}`;
const deliveryKey = (id: string) => `delivery:${id}`;
const clip = (value: string, max: number) => value.trim().slice(0, max);

type Link = { matterId: string; entity_type: string; entity_id: string; rev: number; last_seq: number; decided_seq: number };

/** 只认当前范围内的明确归属。旧关联或多条相互冲突的关联不能用来合并决定。 */
function matterDetails(core: Core, versionOf: (value: unknown) => string) {
  const entities = new Map<string, Map<string, Link>>();
  for (const link of core.store.all<Link>(`select 'matter:v1:'||lower(hex(m.id)) matterId,
    l.entity_type,l.entity_id,m.rev,m.last_seq,m.decided_seq from matter_links l join matters m on m.id=l.matter_id
    where l.role='owner' and l.entity_type in ('inbox','turn','todo','job','issue') and l.from_rev<=m.rev
      and (l.to_rev is null or l.to_rev>=m.rev) and m.state in ('open','paused')`)) {
    if (!/^[1-9]\d*$/.test(link.entity_id) || !Number.isSafeInteger(Number(link.entity_id))) continue;
    const key = link.entity_type + ":" + link.entity_id;
    const owners = entities.get(key) ?? new Map<string, Link>();
    owners.set(link.matterId, link);
    entities.set(key, owners);
  }
  return (row: SubjectFact, cause?: Cause) => {
    const refs = [`todo:${row.todoId}`, `issue:${row.issueId}`, `job:${row.jobRef?.replace(/^J/, "")}`, `job:${cause?.job?.replace(/^J/, "")}`,
      `turn:${cause?.turn}`, `turn:${cause?.requestTurn}`, ...(cause?.mails ?? []).map(id => "inbox:" + id)];
    const sources = new Map(refs.flatMap(ref => [...(entities.get(ref) ?? [])]));
    const source = sources.size === 1 ? sources.values().next().value : undefined;
    if (source) {
      const { matterId, rev, last_seq: total, decided_seq: read } = source;
      row.matterId = matterId;
      row.basisVersion = versionOf([matterId, rev, total, read, row.basis]);
      row.evidenceSummary = core.language === "en"
        ? total > read ? `${total} records, ${total - read} pending` : `${read} reviewed`
        : total > read ? `共 ${total} 条记录，还有 ${total - read} 条待核对` : `已核对 ${read} 条记录`;
    }
    for (const item of row.pending) {
      const stable = /^(?:action:A|grant:G)\d+$/.test(item.subjectKey);
      item.decisionId = stable ? item.cardId : versionOf(["decision", item.subjectKey, item.version]);
      item.basisVersion = versionOf([row.basisVersion, item.version]);
      if (source) { item.matterId = row.matterId; item.evidenceSummary = row.evidenceSummary; }
    }
    return row;
  };
}

/** 只读数据库和插件已缓存的状态，不在列表里查 Git、模型或节点。 */
export function collectSubjectFacts(core: Core, asks: Array<Pick<Ask, "ref" | "text"> & { at?: number }>, versionOf: (value: unknown) => string): SubjectFact[] {
  const { store, gate } = core, now = core.clock.now();
  const facts: SubjectFact[] = [], jobs = new Map<string, string>();
  const attach = matterDetails(core, versionOf);
  const add = (subjectKey: string, title: string, updatedAt: number, next: Next, extra: Partial<SubjectFact> = {}, cause?: Cause) =>
    facts.push(attach({ subjectKey, title: clip(title, 200) || "进行中的事", updatedAt, next, summary: "", pending: [], basis: null, ...extra }, cause));
  const decision = (subjectKey: string, question: string, basis: unknown, cardId?: string, expiresAt?: number): Decision =>
    ({ subjectKey, kind: cardId ? "approval" : "question", question: clip(question, 1000) || "要你决定", cardId, expiresAt, version: versionOf([subjectKey, basis]) });

  const changes = core.changes?.subjects() ?? [], reviews = core.delivery?.list() ?? [];
  for (const change of changes) {
    const root = change.todo ? todoKey(change.todo) : deliveryKey(change.deliveryId);
    jobs.set(change.jobRef, root);
    const ready = change.phase === "ready" && core.effects?.available(change.deliveryId);
    const next: Next = ["preparing", "editing", "capturing", "checking", "verifying", "reviewing"].includes(change.phase) ? "agent"
      : ready ? "decision" : change.phase === "unknown" || change.phase === "ready" ? "wait" : null;
    add(root, change.title, change.updatedAt, next, {
      deliveryId: change.deliveryId, rev: change.rev, jobRef: change.jobRef, issueId: change.issue, todoId: change.todo,
      basis: [change.deliveryId, change.rev, change.version], summary: change.reason ?? "",
      pending: ready ? [decision(`${deliveryKey(change.deliveryId)}:prepare`, "在手机或桌宠核对交付范围", ready.source.version)] : [],
    });
  }
  for (const review of reviews) jobs.set(review.jobRef, review.todoId ? todoKey(review.todoId) : deliveryKey(review.deliveryId));
  const todos = store.all("select id,title,next_text,next_kind,updated_at,rev,version,who,day,question_rev,question_choices,session_task,watch_mode from todos where state='open'");
  const bindings = new Map(todos.filter(todo => todo.next_kind === "ask_owner" && todo.who !== "owner")
    .map(todo => [todo.id, boundIssue(core, todo.id, todo.question_rev)]));
  const decidedViaTodo = new Set(bindings.values());
  for (const issue of core.each(pack => pack.subjectIssues?.()).flat()) {
    const root = issue.todo ? todoKey(issue.todo) : issue.deliveryId ? deliveryKey(issue.deliveryId) : `issue:${issue.id}`;
    if (issue.job && !jobs.has(issue.job)) jobs.set(issue.job, root);
    const basis = [issue.id, issue.rev, issue.status, issue.updated];
    const view = issue.status === "needs_user" && issue.deliveryId && issue.job ? core.changes?.forJob?.(Number(issue.job.slice(1))) : undefined;
    const diagnosis = view && view.deliveryId === issue.deliveryId && view.jobRef === issue.job &&
      view.issue?.id === issue.id && view.issue.rev === issue.rev ? (view.verdict as Reviewed | undefined)?.diagnosis : undefined;
    const checking = diagnosis?.next && deferredDiagnosis(core, issue.id, diagnosis);
    const ask = issue.status === "needs_user" && !decidedViaTodo.has(issue.id) && !checking &&
      !(diagnosis?.next && announced(core, diagnosis.attemptId));
    add(root, issue.title, issue.updated, ask ? "decision" : checking ? "wait" : issue.status === "queued" || issue.status === "doing" ? "agent" : null, {
      basis, dismissible: ask, todoId: issue.todo ?? undefined, issueId: issue.id, projectId: issue.bind ?? undefined, jobRef: issue.job ?? undefined, summary: clip(issue.note, 1000),
      queued: issue.status === "queued",
      pending: ask ? [decision(`issue:${issue.id}:question`, issue.note || issue.title, basis)] : [],
    });
  }

  for (const todo of todos) {
    const { id, title, next_text: text, next_kind: kind, updated_at: at } = todo;
    const root = todoKey(id), basis = [id, todo.rev, todo.version, kind, text];
    const watch = todo.session_task ? core.sessionTasks?.read(root) : undefined;
    if (watch?.canPick && watch.candidates.length) {
      add(root, title, at, "decision", { basis, todoId: id, summary: watch.known,
        pending: [decision(`${root}:pickCommit`, "请选要看的提交", watch.version, undefined, watch.reportBy)] });
      continue;
    }
    const stale = bindings.has(id) && !bindings.get(id) && isStaleQuestion(core, id, todo.question_rev);
    const next = todo.who === "owner" ? todo.day && todo.day <= core.todos.today ? "owner" : null
      : kind === "ask_owner" ? stale ? null : "decision" : kind === "do_now" ? "agent" : kind === "wait_for" || kind === "check_at" ? "wait" : null;
    const choices = (JSON.parse(todo.question_choices) as string[]).map((label, i) => ({ id: `q${todo.question_rev}-${i + 1}`, label }));
    const question = decision(`${root}:question`, text || title, [id, todo.rev, todo.question_rev, text, choices]);
    const watchSummary = todo.watch_mode ? core.watches.summaryFor(id) : undefined;
    add(root, title, at, next, { basis, todoId: id, issueId: bindings.get(id), watchSummary, summary: stale ? "原问题已经失效" : clip(watchSummary?.lastObservation || text || "", 1000),
      pending: next === "decision" ? [{ ...question, choices }] : [] });
  }

  for (const job of store.all("select id,task,todo,started_at from jobs where state='running' and kind!='delivery_effect'")) {
    const ref = `J${job.id}`, root = jobs.get(ref) ?? (job.todo ? todoKey(job.todo) : `job:${ref}`);
    if (jobs.has(ref)) continue;
    add(root, job.task.split("\n", 1)[0], job.started_at, "agent", { jobRef: ref, todoId: job.todo ?? undefined, basis: ref });
  }

  function gateFact(row: Pending): void {
    const grant = row.kind === "standing", ref = `${grant ? "G" : "A"}${row.id}`, action = `${grant ? "grant" : "action"}:${ref}`;
    const effectId = row.action === "delivery_effect" ? (JSON.parse(row.args) as { effectId?: string }).effectId : undefined;
    const effect = effectId ? core.effects?.get(effectId) : undefined;
    const root = row.todo ? todoKey(row.todo) : effect ? deliveryKey(effect.deliveryId) : action;
    const title = grant ? gate.describeGrant(row) : gate.preview(row).split("\n", 1)[0];
    const basis = [ref, row.print, row.state, row.latest_at, title];
    add(root, title, row.created_at, "decision", { basis, todoId: row.todo ?? undefined, deliveryId: effect?.deliveryId,
      pending: [decision(action, title, basis, ref, row.latest_at ?? undefined)],
    }, JSON.parse(row.cause) as Cause);
  }
  for (const row of [...gate.open(), ...gate.grants()]) if (row.state === "card" && !unsaid(core, row) && (row.latest_at === null || row.latest_at > now)) gateFact(row);
  for (const ask of asks) {
    const key = `ask:${core.instanceId}:${ask.ref}`, basis = [ask.ref, ask.text, ask.at];
    add(key, ask.text, ask.at ?? 0, "decision", { basis, pending: [decision(key, ask.text, basis, ask.ref)] });
  }
  for (const card of core.each(pack => pack.phone?.cards(at => new Date(at).toISOString())).flat()) {
    if (card.kind !== "decide" || card.intent === "countdown" || card.intent === "todo") continue;
    if (card.expires_at && Date.parse(card.expires_at) <= now) continue;
    const root = card.subject_ref.type === "agent_session" ? `session-card:${card.subject_ref.id}` : `card:${card.id}`;
    const basis = [card.id, card.updated_at, card.primary, card.choices, card.body];
    add(root, card.headline, Date.parse(card.updated_at) || 0, "decision", { basis,
      dismissible: card.subject_ref.type === "agent_session" && card.tone === "wait" && !card.intent && !card.primary,
      pending: [decision(`card:${card.id}`, card.body || card.headline, basis, card.id, card.expires_at ? Date.parse(card.expires_at) : undefined)],
    });
  }
  return facts;
}
