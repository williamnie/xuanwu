import { ackUnknown, unknownActions } from "./unknownActions.ts";
import { WorkspaceStart } from "./packages/remote/direct.ts";
import { WorkspaceReply, replyExtras } from "./packages/remote/reply.ts";
import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { AppAnswerSubjectSchema, AppCloseUnreceivedSchema, AppCheckWatchSchema, AppDraftReleaseScopeSchema, AppPickWatchCommitSchema, AppPrepareEffectSchema, AppReplySessionSchema, AppSnoozeSubjectSchema, AppSubjectReviewSchema, AppTakeoverSchema, AppTodoChangeSchema, AppWatchNextSchema,
  type AppAnswerSubject, type AppCheckWatch, type AppDraftReleaseScope, type AppPickWatchCommit, type AppPrepareEffect, type AppSnoozeSubject, type AppSubjectCommits, type AppSubjectReceipt, type AppSubjectReview, type AppTakeover, type AppTodoChange, type AppWatchNext } from "../app/appSubjectsContract.ts";
import type { Core } from "./core.ts";
import { projectSubjects, subjectProjection, subjectVersion } from "./subjects.ts";
import { localInstant } from "./followup/time.ts";
import { Refused } from "./turn.ts";
import type { PhoneDevice } from "./package.ts";

// 工作台和网页只关闭当前版本的提醒，不对原任务执行动作。
const Dismiss = Type.Object({
  op: Type.Literal("dismiss"), requestId: AppSnoozeSubjectSchema.properties.requestId,
  subjectKey: AppSnoozeSubjectSchema.properties.subjectKey, version: AppSnoozeSubjectSchema.properties.version,
}, { additionalProperties: false });

const Correction = Type.Object({
  ...Dismiss.properties, op: Type.Literal("correctSession"),
  reason: Type.Union([Type.Literal("handled"), Type.Literal("notMine"), Type.Literal("unneeded"),
    Type.Literal("ignore"), Type.Literal("delegate"), Type.Literal("undo")]),
}, { additionalProperties: false });

const AckUnknown = Type.Object({
  ...Dismiss.properties, op: Type.Literal("ackUnknown"),
  reason: Type.Union([Type.Literal("open"), Type.Literal("folded"), Type.Literal("handled")]),
}, { additionalProperties: false });

const REQUESTS = `create table if not exists owner_requests (
  actor_id text not null, request_id text not null, subject_key text not null,
  op_key text not null, version text not null, payload_hash text not null,
  state text not null, result_json text not null, created_at integer not null, updated_at integer not null,
  primary key(actor_id, request_id)
)`;
export function createOwnerRequests(core: Core): string {
  const { store } = core;
  store.run(REQUESTS);
  store.run(`create table if not exists unknown_dispositions (
    action_id integer primary key references grants(id), rev integer not null, disposition text not null, at integer not null)`);
  return store.tx(() => {
    store.run("create table if not exists owner_profile (slot integer primary key, id text not null)");
    store.run("insert or ignore into owner_profile values (1,?)", crypto.randomUUID());
    return store.get<{ id: string }>("select id from owner_profile where slot=1")!.id;
  });
}
export const subjectGET = (path: string) => path === "subjects" || path === "subject-receipt";
export type SubjectOwner = { actor: string; workspace?: boolean; device?: PhoneDevice; current(): boolean };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const problem = (status: number, message: string) => json({ error: message, message }, status);
const notFound = () => problem(404, "没有这件事，或者现在看不到");
const unauthorized = () => problem(401, "这个入口的凭据已经失效");

export async function readSubjects(core: Core, path: string, url: URL, owner: SubjectOwner, signal?: AbortSignal): Promise<Response> {
  const delivery = core.delivery;
  if (!owner.current()) return unauthorized();
  if (path === "subject-receipt") {
    const requestId = url.searchParams.get("requestId") ?? "";
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) return problem(400, "请求编号不对");
    const found = receipt(core, owner.actor, requestId);
    return found ? json(JSON.parse(found.result_json)) : notFound();
  }
  const key = url.searchParams.get("key"), view = url.searchParams.get("view");
  if (view === "unknownActions") return json({ rows: unknownActions(core) });
  if (view === "sessionCorrections") return json({ rows: core.snoozes.sessionCorrections() });
  if (view === "watch") {
    const detail = key && core.watches.read(key);
    return detail ? json(detail) : notFound();
  }
  if (view === "sessionTask") {
    const detail = key && core.sessionTasks?.read(key);
    return detail ? json(detail) : notFound();
  }
  if (view === "takeover") {
    const detail = key && core.takeovers?.read(key);
    return detail ? json(detail) : notFound();
  }
  if (view === "snoozeOptions") {
    const options = core.snoozes.options(url.searchParams.get("cardId") ?? key ?? "");
    return options ? json(options) : notFound();
  }
  if (view === "wallTime") {
    try {
      return json({ at: localInstant(url.searchParams.get("day") ?? "", url.searchParams.get("time") ?? "", core.todos.zone) });
    } catch (error) {
      if (error instanceof Refused) return problem(400, error.message);
      throw error;
    }
  }
  if (view === "commits") {
    if (!key || !/^session:[0-9a-f]{64}$/.test(key)) return notFound();
    try {
      const found = await delivery?.selection(key, signal);
      if (!owner.current()) return unauthorized();
      if (!found) return notFound();
      return json({
        subjectKey: key, version: subjectVersion([key, found.target, found.identity]), branch: found.identity.branch,
        commits: found.recent.map(one => ({ sha: one.oid, title: one.subject, at: one.committedAt })),
      } satisfies AppSubjectCommits);
    } catch (error) {
      if (error instanceof Refused) return problem(409, error.message);
      throw error;
    }
  }
  const filter = url.searchParams.get("project");
  if (filter && filter !== "other" && (!/^[1-9]\d*$/.test(filter) || !Number.isSafeInteger(Number(filter)))) return problem(400, "项目编号不对");
  const project = filter === "other" ? null : filter ? Number(filter) : undefined;
  const { snapshot, later } = subjectProjection(core, [], key ? undefined : project);
  if (view === "snoozed") return json({ ...snapshot, rows: projectSubjects([], later, project).rows.slice(0, 100) });
  if (view === "today" || view === "upcoming" || view === "undated") return json({
    zone: core.todos.zone, today: core.todos.today, todos: core.todos.mine(view),
    counts: snapshot.counts, snapshotVersion: snapshot.snapshotVersion,
  });
  if (view !== null) return problem(400, "没有这个视图");
  if (!key) return json({ ...snapshot, rows: snapshot.rows.slice(0, 100) });
  const matched = snapshot.rows.find(one => one.subjectKey === key || one.deliveryId && `delivery:${one.deliveryId}` === key);
  if (matched) return json({ snapshotVersion: snapshot.snapshotVersion, row: matched });
  const id = /^delivery:([a-f0-9-]{36})$/.exec(key)?.[1], found = id && delivery?.get(id);
  if (!found) return notFound();
  return json({ snapshotVersion: snapshot.snapshotVersion, row: projectSubjects([found]).rows[0] });
}

function receipt(core: Core, actor: string, requestId: string) {
  return core.store.get<{ payload_hash: string; result_json: string }>(
    "select payload_hash, result_json from owner_requests where actor_id=? and request_id=?", actor, requestId);
}

function reviewFields(args: AppSubjectReview) {
  const { subjectKey, version, sha, baseSha, paths, requirements, requestedAgent } = args;
  return { subjectKey, version, sha, baseSha, paths: paths?.slice().sort() ?? [], requirements: requirements.map(one => one.trim()), requestedAgent: requestedAgent?.trim() };
}

export async function writeSubject(core: Core, body: unknown, owner: SubjectOwner, signal?: AbortSignal): Promise<Response> {
  if (Value.Check(AppCloseUnreceivedSchema, body)) {
    if (!owner.current()) return unauthorized();
    if (!owner.device) return problem(403, "请用原来那台设备核对请求");
    const { requestId, subjectKey } = body;
    // 只处理能在同一事务里核对并登记的表单。已有外发计划不能当作丢失的表单撤回。
    if (!/^(?:todo:(?:new|[1-9]\d*(?::question|:pickCommit)?)|session:[0-9a-f]{64}|action:A[1-9]\d*|grant:G[1-9]\d*|card:.+|delivery:[a-f0-9-]{36}:prepare)$/.test(subjectKey)) {
      return problem(400, "只有待办、稍后和会话表单可以这样撤回");
    }
    // 与原操作共用设备、编号和写事务。先到的那一方决定结果，迟到的提交不能生效。
    return core.store.tx(() => {
      const previous = receipt(core, owner.actor, requestId);
      if (previous) {
        const answer = JSON.parse(previous.result_json);
        return answer.subjectKey === subjectKey ? json(answer) : problem(409, "这个编号属于另一件事");
      }
      const answer = { requestId, subjectKey, state: "rejected" }, now = core.clock.now();
      core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
        owner.actor, requestId, subjectKey, body.op, "", "", answer.state, JSON.stringify(answer), now, now);
      return json(answer);
    });
  }
  if (Value.Check(AppCheckWatchSchema, body)) return checkWatch(core, body, owner);
  if (Value.Check(AppWatchNextSchema, body) || Value.Check(AppPickWatchCommitSchema, body) || Value.Check(AppTakeoverSchema, body)) return await updateSessionTask(core, body, owner);
  if ((body as { op?: unknown } | null)?.op === "createSession") {
    if (!owner.workspace || owner.device) return problem(403, "请在桌面工作台新建会话");
    if (!owner.current()) return unauthorized();
    if (!Value.Check(WorkspaceStart, body)) return problem(400, "新会话的要求没写对");
    const { actor } = owner, { requestId, target, agent, model, text, effort, speed } = body;
    // 未显式设置仍能核对升级前的回执。
    const hash = subjectVersion([body.op, target, agent, model, text, ...(effort || speed ? [effort, speed] : [])]);
    const previous = () => {
      const found = receipt(core, actor, requestId);
      if (found && found.payload_hash !== hash) throw new Refused("这次请求的编号已经用过，内容对不上");
      return found && JSON.parse(found.result_json);
    };
    try {
      const before = previous();
      if (before?.state === "applied") return json(before);
      const remote = core.packages.find(one => one.createSession);
      if (!remote?.createSession) return notFound();
      const subjectKey = await remote.createSession(body, actor, () => {
        if (!owner.current() || !core.packages.includes(remote)) throw new Refused("会话入口已经失效");
        const hit = previous();
        if (hit) return { messageId: hit.messageId, recover: true };
        const messageId = crypto.randomUUID(), now = core.clock.now();
        core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
          actor, requestId, "session:new", body.op, "", hash, "pending", JSON.stringify({ requestId, messageId, state: "pending" }), now, now);
        return { messageId, recover: false };
      });
      if (!owner.current()) return unauthorized();
      const answer = { ...previous(), subjectKey, state: "applied" };
      core.store.run("update owner_requests set subject_key=?,state='applied',result_json=?,updated_at=? where actor_id=? and request_id=?",
        subjectKey, JSON.stringify(answer), core.clock.now(), actor, requestId);
      return json(answer);
    } catch (error) {
      if (!owner.current()) return unauthorized();
      if (error instanceof Refused) return problem(409, error.message);
      throw error;
    }
  }
  if (Value.Check(WorkspaceReply, body) && (!owner.device || Value.Check(AppReplySessionSchema, body))) {
    if (!owner.current()) return unauthorized();
    const { subjectKey, version, text, requestId } = body, { actor } = owner;
    const extras = replyExtras(body);
    const hash = subjectVersion([body.op, subjectKey, version, text, ...(extras ? [extras] : [])]);
    const replay = () => {
      const found = receipt(core, actor, requestId);
      return found && (found.payload_hash === hash ? json(JSON.parse(found.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上"));
    };
    const previous = replay();
    if (previous) return previous;
    const remote = core.packages.find(one => one.replySession);
    if (!remote?.replySession) return notFound();
    try {
      const result = await remote.replySession(subjectKey, version, text, requestId, actor, () => {
        if (!owner.current()) return false;
        const found = receipt(core, actor, requestId);
        return !found || found.payload_hash === hash;
      }, extras);
      if (!owner.current()) return unauthorized();
      return core.store.tx(() => {
        const before = replay();
        if (before) return before;
        const answer = { requestId, subjectKey, state: "applied", result };
        const now = core.clock.now();
        core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
          actor, requestId, subjectKey, body.op, version, hash, answer.state, JSON.stringify(answer), now, now);
        return json(answer);
      });
    } catch (error) {
      if (error instanceof Refused) return problem(409, error.message);
      throw error;
    }
  }
  if ((body as { op?: unknown } | null)?.op === "replySession") return problem(400, "回话请求没写对");
  if (Value.Check(AppPrepareEffectSchema, body) || Value.Check(AppDraftReleaseScopeSchema, body)) return await prepareEffect(core, body, owner);
  if ((!owner.device && Value.Check(Dismiss, body)) || Value.Check(Correction, body) || Value.Check(AckUnknown, body)) return updateSubject(core, body, owner);
  if (Value.Check(AppTodoChangeSchema, body) || Value.Check(AppSnoozeSubjectSchema, body) || Value.Check(AppAnswerSubjectSchema, body)) return updateSubject(core, body, owner);
  const delivery = core.delivery;
  if (!delivery) return notFound();
  if (!owner.current()) return unauthorized();
  if (!Value.Check(AppSubjectReviewSchema, body)) return problem(400, "选版请求没写对");
  const { requestId } = body, { actor } = owner, fields = reviewFields(body);
  const { subjectKey, version, sha, baseSha, paths, requirements, requestedAgent } = fields;
  const hash = subjectVersion(fields);
  const replay = () => {
    const before = receipt(core, actor, requestId);
    if (!before) return undefined;
    return before.payload_hash === hash ? json(JSON.parse(before.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上");
  };
  const previous = replay();
  if (previous) return previous;
  try {
    const found = await delivery.selection(subjectKey, signal);
    if (!owner.current()) return unauthorized();
    if (!found) return notFound();
    return core.store.tx(() => {
      const before = replay();
      if (before) return before;
      if (version !== subjectVersion([subjectKey, found.target, found.identity])) return problem(409, "会话的仓库或分支变了，请重新选版");
      const result = delivery.openReview({
        source: "session", sourceKey: hash, subjectKey, target: found.target, expected: found.identity,
        oid: sha, base: baseSha, paths, requirements, requestedAgent,
      });
      const answer: AppSubjectReceipt = { requestId, subjectKey, state: "applied", result };
      const now = core.clock.now();
      core.store.run("insert into owner_requests values (?,?,?,?,?,?,?, ?,?,?)",
        actor, requestId, subjectKey, "review", version, hash, "applied", JSON.stringify(answer), now, now);
      return json(answer);
    });
  } catch (error) {
    if (error instanceof Refused) return problem(409, error.message);
    throw error;
  }
}

function checkWatch(core: Core, body: AppCheckWatch, owner: SubjectOwner) {
  if (!owner.current()) return unauthorized();
  const { subjectKey, version, op, requestId } = body, { actor } = owner;
  const hash = subjectVersion([op, subjectKey, version]);
  let row: ReturnType<Core["watches"]["canCheck"]> | undefined;
  try {
    const response = core.store.tx(() => {
      const previous = receipt(core, actor, requestId);
      if (previous) return previous.payload_hash === hash ? json(JSON.parse(previous.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上");
      row = core.watches.canCheck(subjectKey, version);
      core.watches.queue(row);
      const answer = { requestId, subjectKey, state: "applied", result: { todoId: row.id, rev: row.rev } };
      const now = core.clock.now();
      core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
        actor, requestId, subjectKey, op, version, hash, answer.state, JSON.stringify(answer), now, now);
      return json(answer);
    });
    if (row) core.watches.kick();
    return response;
  } catch (error) {
    if (error instanceof Refused) return problem(409, error.message);
    throw error;
  }
}

async function updateSessionTask(core: Core, body: AppWatchNext | AppPickWatchCommit | AppTakeover, owner: SubjectOwner): Promise<Response> {
  const tasks = core.sessionTasks;
  if (!tasks) return notFound();
  if (!owner.current()) return unauthorized();
  const { requestId, subjectKey, version, op } = body, { actor } = owner;
  const payload = body.op === "watchNext" ? [body.path, body.baseSha, body.reportBy, body.requirements, ...(body.count && body.count > 1 ? [body.count] : [])]
    : body.op === "takeover" ? body.instruction : body.sha;
  const hash = subjectVersion([op, subjectKey, version, payload]);
  const replay = () => {
    const found = receipt(core, actor, requestId);
    return found && (found.payload_hash === hash ? json(JSON.parse(found.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上"));
  };
  const previous = replay();
  if (previous) return previous;
  try {
    let apply: () => { todoId: number; rev: number };
    if (body.op === "takeover") {
      const takeovers = core.takeovers;
      if (!takeovers) return notFound();
      const prepared = await takeovers.prepare(body);
      apply = () => takeovers.register(prepared, owner.device?.name ?? "网页");
    } else if (body.op === "watchNext") { const prepared = await tasks.prepare(body); apply = () => tasks.register(prepared); }
    else { const prepared = await tasks.preparePick(body); apply = () => tasks.select(prepared); }
    if (!owner.current()) return unauthorized();
    const result = core.store.tx(() => {
      const before = replay();
      if (before) return before;
      const answer = { requestId, subjectKey, state: "applied", result: apply() };
      const now = core.clock.now();
      core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
        actor, requestId, subjectKey, op, version, hash, "applied", JSON.stringify(answer), now, now);
      return json(answer);
    });
    core.tick();
    return result;
  } catch (error) {
    if (error instanceof Refused) return replay() ?? problem(409, error.message);
    throw error;
  }
}

function updateSubject(core: Core, body: AppTodoChange | AppSnoozeSubject | AppAnswerSubject | Static<typeof Dismiss> | Static<typeof Correction> | Static<typeof AckUnknown>, owner: SubjectOwner): Response {
  if (!owner.current()) return unauthorized();
  const { requestId, subjectKey, version, op } = body, { actor } = owner;
  const payload = body.op === "todo" ? Object.fromEntries(Object.entries(body.patch).sort(([a], [b]) => a.localeCompare(b)))
    : body.op === "correctSession" || body.op === "ackUnknown" ? body.reason : body.op === "snooze" ? body.until : body.op === "dismiss" ? null : "choiceId" in body ? { choiceId: body.choiceId } : { text: body.text };
  const hash = subjectVersion([subjectKey, version, op, payload]);
  try {
    const result = core.store.tx(() => {
      const prev = receipt(core, actor, requestId);
      if (prev) return prev.payload_hash === hash ? json(JSON.parse(prev.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上");
      const save = (value: unknown) => {
        const answer = { requestId, subjectKey, state: "applied", result: value };
        const now = core.clock.now();
        core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)",
          actor, requestId, subjectKey, op, version, hash, "applied", JSON.stringify(answer), now, now);
        return answer;
      };
      if (body.op === "answer") {
        let answered: ReturnType<typeof save> | undefined;
        core.todos.answer(subjectKey, version, "choiceId" in body ? { choiceId: body.choiceId } : { text: body.text },
          owner.device?.name ?? "网页", value => { answered = save(value); });
        return json(answered);
      }
      const value = body.op === "ackUnknown" ? ackUnknown(core, subjectKey, version, body.reason)
        : body.op === "correctSession" ? core.snoozes.correctSession(subjectKey, version, body.reason)
        : body.op === "todo" ? core.todos.change(subjectKey, version, body.patch) : core.snoozes.change(subjectKey, version, body.op === "dismiss" ? "dismiss" : body.until);
      const answer = save(value);
      return json(answer);
    });
    if (result.ok) { core.changed(); core.loop.kick(); }
    return result;
  } catch (error) {
    if (error instanceof Refused) return problem(409, error.message);
    throw error;
  }
}

async function prepareEffect(core: Core, body: AppPrepareEffect | AppDraftReleaseScope, owner: SubjectOwner): Promise<Response> {
  if (!core.effects) return notFound();
  if (!owner.device) return problem(403, "请在已配对的手机或桌宠上准备对外操作");
  if (!owner.current()) return unauthorized();
  const { requestId, subjectKey, version, op, kind } = body, { actor, device } = owner;
  const hash = subjectVersion(op === "draftReleaseScope" ? [subjectKey, version, op, kind, body.times, body.period, body.until]
    : body.scopeRef ? [subjectKey, version, op, kind, body.scopeRef] : [subjectKey, version, op, kind]);
  const replay = () => {
    const before = receipt(core, actor, requestId);
    return before && (before.payload_hash === hash ? json(JSON.parse(before.result_json)) : problem(409, "这次请求的编号已经用过，内容对不上"));
  };
  const before = replay();
  if (before) return before;
  try {
    const id = subjectKey.slice("delivery:".length);
    const result = op === "draftReleaseScope" ? await core.effects.draftScope(id, version, kind, body, device.name, owner.current)
      : await core.effects.plan(id, version, kind, device, body.scopeRef);
    if (!owner.current()) return unauthorized();
    return core.store.tx(() => {
      const already = replay();
      if (already) return already;
      const answer = { requestId, subjectKey, state: "applied", result };
      const now = core.clock.now();
      core.store.run("insert into owner_requests values (?,?,?,?,?,?,?,?,?,?)", actor, requestId, subjectKey, op, version, hash, "applied", JSON.stringify(answer), now, now);
      return json(answer);
    });
  } catch (error) {
    if (error instanceof Refused) return problem(409, error.message);
    throw error;
  }
}
