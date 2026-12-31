import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bench, type Bench } from "../../exam/bench.ts";
import { reportFacts } from "../delivery/reportFacts.ts";
import { Book } from "./book.ts";
import { issuesPackage, type BoardDetail } from "./issues.ts";

let dir: string, book: Book, b: Bench, issues: ReturnType<typeof issuesPackage>;
const oid = "b".repeat(40), reason = "已核实版本冲突与重扫场景", opinion = "旧证据仅参与去重。可冻结。";
const calls: string[] = [];
const detail = () => issues.page!.show!("1") as BoardDetail;
const read = async (job: string, id = 1) => await issues.page!.show!(`run?issue=${id}&job=${job}`);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "execution-view-"));
  calls.length = 0;
  const home = () => dir, now = Date.now;
  book = new Book(dir, now, home);
  book.create([1, 2].map(id => ({ project: dir, title: "任务" + id, body: "验收\n## 验收标准\n回放" })), { by: "测试", machine: "本机" });
  issues = issuesPackage({ dir, now, home, own: () => undefined,
    async steps(job) { calls.push(job); return { cut: 0, steps: [{ kind: "said", at: 5, text: "实际过程" }] }; } });
  b = await bench({ packages: [issues], changes: {} as never, review: {} as never });
  const { store } = b.core;
  const target = { cwd: dir, nodeId: "local" }, change = "change-1";
  const request = { source: "issue", issue: { id: 1, rev: 1 }, act: "A1", target, task: "验收", original: "验收", from: { byOwner: true }, args: {}, limit: "commit" };
  const verdict = { deep: true, items: [], audit: { mail: 9 }, reviewId: "review-121", reviewDecision: { action: "accept", reason } };
  const time = { created_at: 1, updated_at: 1 };
  const candidate = { head: oid, root: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git"), objectFormat: "sha1", branch: "refs/heads/main", commits: [{ oid }] };
  store.insert("deliveries", { ...time, kind: "change", delivery_id: change, rev: 1, version: 8, source_key: "change:issue:1:1:A1",
    attempt_id: "attempt120", job_id: 120, phase: "blocked", reason: "技术复核通过，尚未放行", candidate_id: "candidate120",
    request_json: JSON.stringify(request), outcome_json: JSON.stringify(verdict) });
  for (const job of [118, 120, 121, 122]) {
    const review = job >= 121, delivery = review ? "review-" + job : change, attempt = "attempt" + job;
    const sourceKey = "candidate120-check-" + (job === 121 ? 9 : 10);
    if (review) {
      const original = { source: "change", sourceKey, target, oid: job === 121 ? oid : "c".repeat(40),
        expected: candidate, deep: { series: change + "-1", goal: "复核" }, requirements: ["检查"], paths: [] };
      store.insert("deliveries", { ...time, kind: "review", delivery_id: delivery, rev: 1, version: 5, source_key: "change:" + sourceKey,
        attempt_id: attempt, job_id: job, phase: "done", request_json: JSON.stringify(original),
        outcome_json: JSON.stringify({ text: job === 121 ? opinion : "别的版本", findings: [], unchecked: [] }) });
    }
    store.insert("jobs", { id: job, started_at: job, ended_at: job + 1, state: review ? "done" : "failed", kind: review ? "code_look" : "code",
      task: "工作", by_owner: 1, result: review ? "【程序看到的】\n提交了：\n  abc1234 不能从评审意见认领提交" : "旧记录" });
    store.insert("delivery_attempts", { delivery_id: delivery, ...time, created_at: job, rev: 1, node_id: "local", attempt_id: attempt,
      job_ref: "J" + job, state: review ? "done" : "blocked", candidate_id: review ? null : "candidate" + job,
      receipt_json: JSON.stringify(review ? {
        state: "done", link: { deliveryId: delivery, rev: 1, attemptId: attempt, nodeId: "local", jobRef: "J" + job },
        result: { text: job === 121 ? opinion : "别的版本", findings: [], unchecked: [] },
      } : { ok: true, agent: "codex", thread: "author", said: "交付" }) });
    if (!review) store.insert("delivery_candidates", { delivery_id: delivery, attempt_id: attempt, rev: 1, created_at: job,
      candidate_id: "candidate" + job, snapshot_json: JSON.stringify(candidate) });
  }
  book.set(1, { status: "needs_user", act: "A1", job: "J120", deliveryId: change, deliveryVersion: 8, note: "旧推送误判" });
  book.log(1, "程序", "派出去了，J118");
  book.log(1, "程序", "把验收问题交回原来的会话，J120");
  book.log(1, "主人", "派出去了，J122");
  book.log(1, "程序", "核实了 J122 的文字描述");
  // 恢复错位的旧历史即使像程序写的一样，也不能转移一条受管派单。
  book.log(2, "程序", "派出去了，J120");
  book.log(2, "程序", "派出去了，J121");
});

afterEach(() => {
  b?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("真实作者与独立评审按时间归到原卡，旧失败保留，最新结果展示主脑判定与评审原话", () => {
  const current = detail();
  expect(current.runs.map(run => [run.job, run.state, (run as { role?: string }).role])).toEqual([
    ["J118", "failed", "author"], ["J120", "failed", "author"], ["J121", "done", "review"],
  ]);
  for (const part of ["J120", "J121", oid, reason, opinion]) expect(current.result).toContain(part);
  expect(current.issue.status).toBe("needs_user");
  expect(current.result).not.toContain("别的版本");
  expect(current.commits).toEqual([]);
});

test("评审和补做过程按可信归属读取，拒绝其他卡、跨版本与冒名历史", async () => {
  await expect(read("J121")).resolves.toMatchObject({ steps: [{ text: "实际过程" }] });
  await expect(read("J120")).resolves.toBeDefined();
  await expect(read("J121", 2)).rejects.toThrow();
  await expect(read("J120", 2)).rejects.toThrow();
  await expect(read("J122")).rejects.toThrow();
  expect(calls).toEqual(["J121", "J120"]);
});

test("原单改版或重新排队后仅保留历史，不把旧验收贴在新工作上", () => {
  book.set(1, { rev: 2, result: "新版本" });
  expect(detail().result).toBe("新版本");
  expect(detail().runs.map(r => r.job)).toContain("J121");
  book.set(1, { rev: 1, status: "queued", act: "A2", result: "" });
  expect(detail().result).toBe("");
});

test("已验收卡只允许主人放行，复核中的重复操作不能打断当前任务", async () => {
  const stage = (phase: string) => b.core.store.run("update deliveries set phase=? where delivery_id='change-1'", phase);
  stage("reviewing");
  expect(detail().issue).toMatchObject({ reviewState: "reviewing" });
  await expect(issues.page!.press({ act: "move", issues: [1], to: "queued" })).rejects.toThrow();
  stage("accepted");
  expect(detail().issue).toMatchObject({ status: "needs_user", reviewState: "accepted" });
  const action = issues.actions.find(a => a.name === "move_issue")!;
  expect(await action.run({ issues: [1], to: "done", note: "复核完成" }, "")).toMatchObject({ ok: false });
  expect(detail().issue.status).toBe("needs_user");
  await issues.page!.press({ act: "move", issues: [1], to: "done" });
  expect(detail().issue).toMatchObject({ status: "done", note: expect.stringContaining("放行") });
  expect(detail().issue.note).not.toContain("没另外验");
});

test("R27 原作者缺成功回执时不展示技术通过，评审记录仍可查", () => {
  b.core.store.run("update delivery_attempts set receipt_json=null where job_ref='J120'");
  const current = detail();
  expect(current.result).not.toContain("技术验收通过");
  expect(current.result).toContain(opinion);
});

for (const job of ["J120", "J121"]) test(`R27 已验收后 ${job} 原回执缺失，详情和卡片不再认作已通过，不能消耗放行`, async () => {
  b.core.store.run("update deliveries set phase='accepted' where delivery_id='change-1'");
  book.set(1, { note: "技术复核通过，待放行" });
  expect(detail().issue.reviewState).toBe("accepted");
  b.core.store.run("update delivery_attempts set receipt_json=null where job_ref=?", job);
  expect(await reportFacts(b.core, "J120")).not.toContain("通过");
  expect(detail().issue.reviewState).not.toBe("accepted");
  expect(detail().issue.note).not.toContain("通过");
  expect(detail().result).not.toContain("技术验收通过");
  await expect(issues.page!.press({ act: "move", issues: [1], to: "done" })).rejects.toThrow();
  expect(detail().issue.status).toBe("needs_user");
});
