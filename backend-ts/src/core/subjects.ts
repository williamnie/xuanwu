import { createHash } from "node:crypto";
import type { AppSubjects } from "../app/appSubjectsContract.ts";
import type { Core } from "./core.ts";
import type { Reviews } from "./packages/delivery/reviews.ts";
import { collectSubjectFacts, type SubjectFact } from "./subjectFacts.ts";
import { unsaid } from "./spoken.ts";
import type { Ask } from "./web/asks.ts";

/** 按实际可见数据生成版本。快照版本不承担授权。 */
export const subjectVersion = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
type Review = ReturnType<Reviews["list"]>[number];

export function projectSubjects(reviews: Review[], facts: SubjectFact[] = [], project?: number | null): AppSubjects {
  const reviewed = reviews.map((review): SubjectFact => {
    const running = review.phase === "preparing" || review.phase === "dispatching" || review.phase === "running";
    const waiting = review.phase === "unknown" || review.phase === "stopping";
    const status = review.phase === "done" ? "看完了" : review.phase === "failed" ? "没能看完" : review.phase === "stopped" ? "已停"
      : review.phase === "unknown" ? "还没收到评审回执" : review.phase === "stopping" ? "已要求停，尚未确认" : "正在看";
    const sourceKey = /^session:[0-9a-f]{64}$/.test(review.subjectKey ?? "") ? review.subjectKey : undefined;
    return {
      subjectKey: review.todoId ? `todo:${review.todoId}` : `delivery:${review.deliveryId}`, basis: [review.deliveryId, review.rev, review.version],
      todoId: review.todoId,
      deliveryId: review.deliveryId, rev: review.rev, next: running ? "agent" : waiting ? "wait" : null,
      title: `${status} · ${review.oid.slice(0, 12)}`, summary: review.reason ?? review.result?.text?.slice(0, 1000) ?? review.result?.findings[0]?.text ?? "",
      updatedAt: review.updatedAt, jobRef: review.jobRef, sourceKey, pending: [],
      ...(waiting ? { uncertainReason: status } : {}),
      ...(review.result ? { result: { oid: review.oid, base: review.base, requirements: review.requirements, paths: review.paths, ...review.result } } : {}),
    };
  });
  const lists = new Map<string, SubjectFact[]>();
  for (const fact of [...reviewed, ...facts]) {
    const list = lists.get(fact.subjectKey);
    if (list) list.push(fact); else lists.set(fact.subjectKey, [fact]);
  }
  const precedence = ["decision", "owner", "agent", "wait", null] as const;
  const rows = [...lists.values()].map((list): AppSubjects["rows"][number] => {
    const { basis: _, ...first } = list[0];
    const pending = [...new Map(list.flatMap(one => one.pending).map(one => [one.subjectKey, one])).values()];
    const links = new Set(list.flatMap(item => item.matterId ?? []));
    const linked = links.size === 1 ? list.find(item => item.matterId) : undefined;
    const next = precedence.find(next => list.some(one => one.next === next)) ?? null;
    const hasWork = list.filter(one => one.next === "agent");
    return { ...first, matterId: linked?.matterId, evidenceSummary: linked?.evidenceSummary,
      basisVersion: pending.length === 1 ? pending[0].basisVersion : linked?.basisVersion,
      decisionId: pending.length === 1 ? pending[0].decisionId : undefined, projectId: list.find(one => one.projectId !== undefined)?.projectId, watchSummary: list.find(one => one.watchSummary)?.watchSummary,
      pending, next, version: subjectVersion([first.subjectKey, list.map(one => one.basis), pending]),
      updatedAt: Math.max(...list.map(one => one.updatedAt)), summary: first.summary || list.find(one => one.summary)?.summary || "",
      ...(hasWork.length && hasWork.every(one => one.queued) ? { queued: true } : {}),
    };
  }).sort((a, b) => b.updatedAt - a.updatedAt || a.subjectKey.localeCompare(b.subjectKey));
  // 详情保留每一个可操作的原卡号。只对摘要按事项归并，不能把两个独立的批准合成一个。
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = row.matterId ?? row.subjectKey;
    const group = groups.get(key);
    if (group) group.push(row); else groups.set(key, [row]);
  }
  const counts = { waiting: 0, today: 0, running: 0, queued: 0 };
  for (const group of groups.values()) {
    const next = precedence.find(kind => group.some(row => row.next === kind));
    if (next === "decision") counts.waiting++;
    if (next === "owner") counts.today++;
    if (next === "agent") {
      counts.running++;
      if (group.every(row => row.next !== "agent" || row.queued)) counts.queued++;
    }
  }
  // 详情、各端待决卡和角标都从全量事项读取，只有对外列表在返回时截页。
  const shown = rows.filter(one => project === undefined || (one.projectId ?? null) === project);
  return { rows: shown, counts, snapshotVersion: subjectVersion({ rows, counts }) };
}

export function subjectProjection(core: Core, asks: Array<Pick<Ask, "ref" | "text"> & { at?: number }> = [], project?: number | null) {
  const { active, later, hiddenCards, dismissible } = core.snoozes.project(collectSubjectFacts(core, asks, subjectVersion));
  for (const row of core.gate.open()) if (unsaid(core, row)) hiddenCards.add(`A${row.id}`);
  return { snapshot: projectSubjects(core.delivery?.list() ?? [], active, project), later, hiddenCards, dismissible };
}
export const subjectsOf = (core: Core, asks: Array<Pick<Ask, "ref" | "text"> & { at?: number }> = []): AppSubjects => subjectProjection(core, asks).snapshot;
