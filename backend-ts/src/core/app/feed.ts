import { deviceLocale, fixed, progressText } from "../words.ts";
import { APP_CONTRACT, type AppCard, type AppFeedItem, type AppFeedPage } from "../../app/appContract.ts";
import { filesOf } from "../attachments.ts";
import type { Core } from "../core.ts";
import { levelOf } from "../package.ts";
import type { Pending } from "../gateRows.ts";
import type { Ask } from "../web/asks.ts";
import { subjectProjection } from "../subjects.ts";

const KEEP = 100;
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;

/**
 * 手机和桌宠看到的：同一段对话，加上等主人点的卡、倒计时和在跑的活。
 * 用的是现成 App 的合同（app.v1），多了两种卡：intent=countdown 数完就做，只能取消；intent=confirm 点了才做。
 */
export function feedOf(core: Core, skew: number, asks: Ask[] = []): AppFeedPage {
  const time = (at: number) => new Date(at - skew).toISOString();
  const { store, gate, loop, t } = core;
  // 回话跟它回的那句配成一对（:0 和 :1），一回合答了几句的，挂在最后一句上。
  const talk = store.all(`select c.*, case when c.how='reply' then (select max(id) from conversation o where o.how='owner' and o.turn=c.turn) end said
    from conversation c where held=0 order by at desc, id desc limit ${KEEP}`).reverse().map((row): AppFeedItem => ({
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
  const { snapshot: subjects, hiddenCards } = subjectProjection(core, asks);
  const reviewed = subjects.rows.flatMap((row): AppCard[] => {
    const { result } = row;
    if (!result || !row.jobRef) return [];
    const id = row.jobRef;
    return [{
      schema: "app.card.v1", id, kind: "delivered", tone: "done", label: fixed(t, "看完了"), subject_ref: { type: "work", id },
      headline: row.title, body: [row.summary, `看的是 ${result.oid.slice(0, 12)}`, `没验：${result.unchecked.join("；")}`].filter(Boolean).join("\n"),
      evidence: result.findings.map(one => ({ label: `${one.side === "base" ? "基线 " : ""}${one.path}:${one.line}`.slice(0, 200), text: one.text })),
      facts: [{ key: "review", label: "版本", value: result.oid }],
      risk: "low", secondary: [], updated_at: time(row.updatedAt),
    }];
  });
  return {
    contract: APP_CONTRACT,
    items: [...talk, ...[...jobs, ...open, ...plugged, ...reviewed].filter(card => !hiddenCards.has(card.id)).map((card): AppFeedItem => ({ type: "card", id: card.id, card, at: card.updated_at }))],
    status: { language: deviceLocale(core.language), waiting: subjects.counts.waiting, running: subjects.counts.running, queued: subjects.counts.queued,
      today: subjects.counts.today, subjects_version: subjects.snapshotVersion, ...(loop.current ? { state_text: t("正在想") } : {}) },
  };
}

function riskOf(core: Core, row: Pending): boolean { const action = core.actions.get(row.action); return !!action && levelOf(action, JSON.parse(row.args)) === "irreversible"; }
function cardOf(core: Core, row: Pending, time: (at: number) => string): AppCard {
  const { t } = core;
  const standing = row.kind === "standing";
  const id = `${standing ? "G" : "A"}${row.id}`;
  const counting = row.state === "counting";
  // 主人自己刚说的不用再念给他听，别人提的才写明是谁、原话是什么。
  const from = JSON.parse(row.cause) as { from?: string; name?: string; words?: string; releasedAt?: number };
  const cause = from.from === "owner" ? {} : from;
  // 第一行是大白话，后面跟着原文和命令。
  const [first, ...rest] = standing ? [core.gate.describeGrant(row, t)] : core.gate.preview(row, t).split("\n");
  const body = [rest.join("\n"), cause.words ? t("{0}：{1}", cause.name ?? "", clip(cause.words, 300)) : "", core.gate.ownerNote(row)].filter(Boolean).join("\n");
  return {
    schema: "app.card.v1", id, kind: "decide", tone: "wait", label: counting ? row.held ? t("按住了") : t("马上要做") : standing ? t("长期授权") : t("等你点"), intent: counting ? "countdown" : "confirm",
    subject_ref: { type: "action_proposal", id }, headline: first,
    ...(cause.name ? { source: t("{0}提的", cause.name) } : {}), ...(body ? { body } : {}),
    risk: standing || riskOf(core, row) ? "high" : "low",
    ...(counting ? { secondary: [{ label: t("取消"), decision: "reject" }] } : { primary: { label: t("同意"), decision: "approve" }, secondary: [{ label: t("不做"), decision: "reject" }] }),
    ...(counting ? { progress: { stage: row.held ? t("你说了话，先按住，读完再决定。还没有做") : t("准备开始") } } : {}),
    ...(counting && !row.held && row.shown_at && row.due_at ? { expires_at: time(row.due_at) } : {}),
    updated_at: time(from.releasedAt ?? row.created_at),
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
