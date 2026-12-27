import { createHash } from "node:crypto";
import type { AppSubjects } from "../app/appSubjectsContract.ts";
import type { Core } from "./core.ts";
import type { Reviews } from "./packages/delivery/reviews.ts";

/** 按实际可见数据生成版本。快照版本不承担授权。 */
export const subjectVersion = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
type Review = ReturnType<Reviews["list"]>[number];

export function projectSubjects(reviews: Review[]): AppSubjects {
  const rows = reviews.map((review): AppSubjects["rows"][number] => {
    const running = review.phase === "preparing" || review.phase === "dispatching" || review.phase === "running";
    const waiting = review.phase === "unknown" || review.phase === "stopping";
    const status = review.phase === "done" ? "看完了" : review.phase === "failed" ? "没能看完" : review.phase === "stopped" ? "已停"
      : review.phase === "unknown" ? "还没收到评审回执" : review.phase === "stopping" ? "已要求停，尚未确认" : "正在看";
    const sourceKey = /^session:[0-9a-f]{64}$/.test(review.subjectKey ?? "") ? review.subjectKey : undefined;
    return {
      subjectKey: `delivery:${review.deliveryId}`, version: subjectVersion([review.deliveryId, review.rev, review.version]),
      deliveryId: review.deliveryId, rev: review.rev, next: running ? "agent" : waiting ? "wait" : null,
      title: `${status} · ${review.oid.slice(0, 12)}`, summary: review.reason ?? review.result?.findings[0]?.text ?? "",
      updatedAt: review.updatedAt, jobRef: review.jobRef, sourceKey, pending: [],
      ...(waiting ? { uncertainReason: status } : {}),
      ...(review.result ? { result: { oid: review.oid, base: review.base, requirements: review.requirements, paths: review.paths, ...review.result } } : {}),
    };
  });
  const counts = { waiting: 0, today: 0, running: rows.filter(one => one.next === "agent").length, queued: 0 };
  return { rows, counts, snapshotVersion: subjectVersion({ rows, counts }) };
}

export const subjectsOf = (core: Core): AppSubjects => projectSubjects(core.delivery?.list() ?? []);
