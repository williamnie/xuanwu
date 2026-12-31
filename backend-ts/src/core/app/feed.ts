import { deviceLocale, fixed, progressText } from "../words.ts";
import { APP_CONTRACT, type AppCard, type AppFeedItem, type AppFeedPage } from "../../app/appContract.ts";
import { filesOf } from "../attachments.ts";
import type { Core } from "../core.ts";
import { levelOf } from "../package.ts";
import type { Cause, Pending } from "../gateRows.ts";
import type { Ask } from "../web/asks.ts";
import { causeLine, onButtons, saidFor, spokenQuestion } from "../spoken.ts";
import { subjectProjection } from "../subjects.ts";
import { clockAt, dayAt } from "../followup/time.ts";

const KEEP = 100;
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;

/**
 * 手机和桌宠看到的：同一段对话，加上等主人点的卡、倒计时和在跑的活。
 * 用的是现成 App 的合同（app.v1），多了两种卡：intent=countdown 数完就做，只能取消；intent=confirm 点了才做。
 */
export function feedOf(core: Core, skew: number, asks: Ask[] = [], deviceId?: string): AppFeedPage {
  const time = (at: number) => new Date(at - skew).toISOString();
  const due = (at: number) => `${dayAt(at, core.todos.zone)} ${clockAt(at, core.todos.zone)}`;
  const { store, gate, loop, t } = core;
  const { work: activity, state } = loop.contextStatus();
  const stage = state === "rebuilding" ? t("正在重建上下文") : state === "preparing" ? t("正在整理上下文")
    : activity === "queued" ? t("正在排队") : activity === "tool" ? t("正在调用工具")
    : activity === "model" || loop.current ? t("正在想") : undefined;
  const { snapshot: subjects, hiddenCards } = subjectProjection(core, asks);
  // 正摆在按钮上面的话，和按钮是一条，这里不再念第二遍。
  const pressed = onButtons(core, hiddenCards);
  // 回话跟它回的那句配成一对（:0 和 :1），一回合答了几句的，挂在最后一句上。
  const talk = store.all(`select c.*, case when c.how='reply' then (select max(id) from conversation o where o.how='owner' and o.turn=c.turn) end said
    from conversation c where held=0 order by at desc, id desc limit ${KEEP}`).reverse().filter(row => row.how !== "proactive" || !pressed.has(row.text)).map((row): AppFeedItem => ({
    type: "message", id: row.how === "owner" ? `c${row.id}:0` : row.said ? `c${row.said}:1` : `c${row.id}`,
    role: row.how === "owner" ? "user" : "xuanwu", text: row.how === "reminder" ? t("{0}：{1}", t("提醒"), row.text) : row.text, at: time(row.at),
    ...attachmentsOf(row), ...toolsOf(row.id, JSON.parse(row.did) as string[]),
  }));
  const open = [...gate.open(), ...gate.grants()].filter(row => row.state === "counting" || row.state === "card").map(row => cardOf(core, row, time)).concat(asks.map(({ ref, text, at }): AppCard => ({
    schema: "app.card.v1", id: ref, kind: "decide", tone: "wait", label: t("网页上要改"), intent: "confirm", subject_ref: { type: "action_proposal", id: ref }, headline: text,
    body: t("有人在玄武的网页上按了这个。不是你按的就点不做。"), risk: "high", primary: { label: t("同意"), decision: "approve" }, secondary: [{ label: t("不做"), decision: "reject" }], updated_at: time(at),
  })));
  const jobs = store.all("select * from jobs where state='running' and kind!='delivery_effect' order by id").map((job): AppCard => ({
    schema: "app.card.v1", id: `J${job.id}`, kind: "running", tone: "run", label: t("在办"), intent: "task", subject_ref: { type: "work", id: `J${job.id}` },
    headline: clip(job.task, 200), risk: "low", secondary: [{ label: t("停下"), decision: "reject" }], progress: { stage: progressText(t, job.progress) || t("在办") }, updated_at: time(job.started_at),
  }));
  const plugged = core.packages.flatMap(pack => pack.phone?.cards(time) ?? []);
  const questions = subjects.rows.flatMap(row => row.pending.flatMap((pending): AppCard[] => {
    if (pending.kind !== "question" || !/^todo:\d+:question$/.test(pending.subjectKey)) return [];
    const id = `T${row.todoId}`, options = pending.choices ?? [], spoken = spokenQuestion(core, pending.question);
    return [{ schema: "app.card.v1", id: `subject-question:${id}:${pending.version}`, kind: "decide", ...(spoken ? { tone: "xuanwu", label: t("玄武"), headline: pending.question } as const : { tone: "wait", label: fixed(t, "在问你"), headline: row.title, body: pending.question } as const),
      intent: "subject_question", subject_ref: { type: "work", id },
      risk: "low", ...(options.length ? { choices: options, default_choice: options[0].id, primary: { label: fixed(t, "回答"), decision: "approve" as const } } : {}),
      secondary: [], updated_at: time(row.updatedAt),
    }];
  }));
  const followups = subjects.rows.flatMap((row): AppCard[] => {
    const watch = row.todoId ? core.sessionTasks?.read(`todo:${row.todoId}`) : undefined;
    const pick = row.pending.find(one => one.subjectKey === row.subjectKey + ":pickCommit");
    if (pick && watch?.canPick && watch.candidates.length) return [{
      schema: "app.card.v1", id: `watch-pick:T${row.todoId}:${pick.version}`, kind: "decide", tone: "wait", label: fixed(t, "要你定"),
      intent: "watch_pick", subject_ref: { type: "work", id: `T${row.todoId}` }, headline: row.title, body: watch.known,
      risk: "low", primary: { label: fixed(t, "看这一版"), decision: "approve" }, secondary: [],
      choices: watch.candidates.map(one => ({ id: one.oid, label: `${one.oid.slice(0, 12)} ${one.subject ?? ""}`.trim() })),
      updated_at: time(watch.choicesAt ?? row.updatedAt),
    }];
    if (!row.todoId || !row.watchSummary) return [];
    const { watchSummary: facts } = row;
    return [{ schema: "app.card.v1", id: `T${row.todoId}`, kind: "running", tone: "wait", label: fixed(t, "在跟进"),
      intent: "followup", subject_ref: { type: "work", id: `T${row.todoId}` }, headline: row.title,
      source: facts.sourceLabel || undefined, body: [facts.lastObservation, facts.unavailableReason].filter(Boolean).join("\n") || undefined,
      facts: [{ label: fixed(t, "在等"), value: facts.waitingFor }, ...(facts.lastSuccessAt === null ? [] : [{ label: fixed(t, "上次查全"), value: due(facts.lastSuccessAt) }]),
        ...(facts.intervalMinutes ? [{ label: fixed(t, "补查间隔"), value: t("{0} 分钟", facts.intervalMinutes) }] : []),
        ...(facts.nextAt === null ? [] : [{ label: fixed(t, "下次看"), value: due(facts.nextAt) }]),
        ...(facts.reportBy === null ? [] : [{ label: fixed(t, "最晚报告"), value: due(facts.reportBy) }]), { label: fixed(t, "何时结束"), value: facts.finishWhen }],
      risk: "low", ...(facts.mode === "reminder" ? {} : { primary: { label: fixed(t, "现在看一眼"), decision: "approve" as const } }),
      secondary: [{ label: t("停下"), decision: "reject" }], updated_at: time(row.updatedAt),
    }];
  });
  const ready = (core.changes?.subjects() ?? []).flatMap((row): AppCard[] => {
    const available = core.effects?.available(row.deliveryId, deviceId);
    if (!available) {
      const optional = core.effects?.optionalDelivery(row.deliveryId);
      return optional ? [{ schema: "app.card.v1", id: `delivery-next:${row.deliveryId}:${optional.version}`, kind: "delivered", tone: "done",
        label: fixed(t, "本地已交付"), intent: "delivery_next", subject_ref: { type: "work", id: row.jobRef },
        headline: row.title.slice(0, 200), body: row.reason || undefined, facts: [{ key: "version", label: fixed(t, "已核对的版本"), value: optional.oid }],
        risk: "low", primary: { label: fixed(t, optional.kinds.length > 1 ? "核对交付范围" : optional.kinds[0] === "push" ? "核对推送范围" : "核对上线范围"), decision: "approve" },
        choices: optional.kinds.map(id => ({ id, label: fixed(t, id === "push" ? "准备推送" : "准备上线已推的版本") })),
        secondary: [], updated_at: time(row.updatedAt) }] : [];
    }
    const { source, kinds } = available;
    const pending = subjects.rows.flatMap(one => one.pending).find(item => item.subjectKey === `delivery:${row.deliveryId}:prepare`);
    if (!pending) return [];
    return [{ schema: "app.card.v1", id: `delivery-ready:${row.deliveryId}:${pending.version}`, kind: "decide", tone: "wait", label: fixed(t, "可以准备交付"),
      intent: "delivery_ready", subject_ref: { type: "work", id: row.jobRef }, headline: row.title.slice(0, 200),
      body: fixed(t, "先核对这次的版本和目标。准备好之后还会请你确认。"),
      facts: [{ key: "version", label: fixed(t, "版本"), value: source.oid }],
      risk: "high", primary: { label: fixed(t, "核对交付范围"), decision: "approve" }, secondary: [],
      choices: kinds.flatMap(({ kind, profile, scopes }) => [{ id: kind, label: fixed(t, kind === "deploy" ? "准备上线" : profile.trigger === "auto" ? "准备推送并自动上线" : "准备推送") },
        ...scopes.map(scope => ({ id: `${kind}:${scope}`, label: `${fixed(t, kind === "deploy" ? "按已批准范围上线" : "按已批准范围推送")} · ${scope}` }))]),
      updated_at: time(row.updatedAt),
    }];
  });
  const reviewed = subjects.rows.flatMap((row): AppCard[] => {
    const { result } = row;
    if (!result || !row.jobRef) return [];
    const id = row.jobRef;
    return [{
      schema: "app.card.v1", id, kind: "delivered", tone: "done", label: fixed(t, "看完了"), subject_ref: { type: "work", id },
      headline: row.title, body: [result.text ?? row.summary, `看的是 ${result.oid.slice(0, 12)}`, `没验：${result.unchecked.join("；")}`].filter(Boolean).join("\n"),
      evidence: result.findings.map(one => ({ label: `${one.side === "base" ? "基线 " : ""}${one.path}:${one.line}`.slice(0, 200), text: one.text })),
      facts: [{ key: "review", label: "版本", value: result.oid }],
      risk: "low", secondary: [], updated_at: time(row.updatedAt),
    }];
  });
  const decisions = new Map<string, (typeof subjects.rows)[number]["pending"][number]>();
  for (const row of subjects.rows) for (const item of row.pending) {
    const id = item.cardId ?? (item.subjectKey.endsWith(":question") ? `subject-question:T${row.todoId}:${item.version}`
      : item.subjectKey.endsWith(":pickCommit") ? `watch-pick:T${row.todoId}:${item.version}`
      : item.subjectKey.endsWith(":prepare") ? `delivery-ready:${row.deliveryId}:${item.version}` : undefined);
    if (id) decisions.set(id, item);
  }
  const work = new Map(subjects.rows.flatMap(row => row.matterId && row.jobRef ? [[row.jobRef, row] as const] : []));
  const seen = new Set<string>();
  const cards = [...jobs, ...open, ...plugged, ...reviewed, ...questions, ...followups, ...ready].flatMap((card): AppFeedItem[] => {
    if (hiddenCards.has(card.id)) return [];
    const item = card.kind === "decide" ? decisions.get(card.id) : undefined;
    if (item?.decisionId) {
      if (seen.has(item.decisionId)) return [];
      seen.add(item.decisionId);
      const { matterId, decisionId, basisVersion, evidenceSummary } = item;
      card = { ...card, matterId, decisionId, basisVersion, evidenceSummary };
    }
    if (card.kind !== "decide" && card.subject_ref.type === "work") {
      const source = work.get(card.subject_ref.id);
      if (source) {
        const { matterId, basisVersion, evidenceSummary } = source;
        card = { ...card, matterId, basisVersion, evidenceSummary };
      }
    }
    return [{ type: "card", id: card.id, card, at: card.updated_at }];
  });
  return {
    contract: APP_CONTRACT,
    items: [...talk, ...cards],
    status: { language: deviceLocale(core.language), waiting: subjects.counts.waiting, running: subjects.counts.running, queued: subjects.counts.queued,
      today: subjects.counts.today, subjects_version: subjects.snapshotVersion, ...(stage ? { state_text: stage } : {}) },
  };
}

function riskOf(core: Core, row: Pending): boolean { const action = core.actions.get(row.action); return !!action && levelOf(action, JSON.parse(row.args)) === "irreversible"; }
function cardOf(core: Core, row: Pending, time: (at: number) => string): AppCard {
  const { t } = core;
  const standing = row.kind === "standing";
  const id = `${standing ? "G" : "A"}${row.id}`;
  const counting = row.state === "counting";
  // 主人自己刚说的不用再念给他听，别人提的才写明是谁、原话是什么。
  const { releasedAt } = JSON.parse(row.cause) as Cause;
  const cause = causeLine(core, row), said = row.state === "card" ? saidFor(core, row) : undefined;
  // 第一行是大白话，后面跟着原文和命令。
  const [first, ...rest] = standing ? [core.gate.describeGrant(row, t)] : core.gate.preview(row, t).split("\n");
  const body = [said ? [first, ...rest].join("\n") : rest.join("\n"), cause?.words ? t("{0}：{1}", cause.name, clip(cause.words, 300)) : "", core.gate.ownerNote(row)].filter(Boolean).join("\n");
  return {
    schema: "app.card.v1", id, kind: "decide", tone: said ? "xuanwu" : "wait", label: said ? t("玄武") : counting ? row.held ? t("按住了") : t("马上要做") : standing ? t("长期授权") : t("等你点"), intent: counting ? "countdown" : "confirm",
    subject_ref: { type: "action_proposal", id }, headline: said ?? first,
    ...(cause?.name && !said ? { source: t("{0}提的", cause.name) } : {}), ...(body ? { body } : {}),
    risk: standing || riskOf(core, row) ? "high" : "low",
    ...(counting ? { secondary: [{ label: t("取消"), decision: "reject" }] } : { primary: { label: t("同意"), decision: "approve" }, secondary: [{ label: t("不做"), decision: "reject" }] }),
    ...(counting ? { progress: { stage: row.held ? t("你说了话，先按住，读完再决定。还没有做") : t("准备开始") } } : {}),
    ...(counting && !row.held && row.shown_at && row.due_at ? { expires_at: time(row.due_at) } : {}),
    updated_at: time(releasedAt ?? row.created_at),
  };
}

function attachmentsOf(row: { files?: string }) {
  const files = filesOf(row);
  return files.length ? { attachments: files.map(({ id, kind, name, mime, size }) => ({ id, kind, name, mime, size })) } : {};
}

/** 这一回合真做了什么，收在回话上面。 */
function toolsOf(id: number, did: string[]) {
  return did.length ? { tools: did.slice(0, 100).map((label, i) => ({ id: `c${id}-${i}`, name: "did", label: clip(label, 200), state: "done" as const })) } : {};
}
