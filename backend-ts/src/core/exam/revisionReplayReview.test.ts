import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Mail } from "../inbox.ts";
import { basisOf, sealMaterial } from "../packages/delivery/reviewBasis.ts";
import type { ReviewTask } from "../packages/delivery/reviewTypes.ts";
import { openShop } from "../packages/delivery/shopFixture.ts";
import { Book } from "../packages/issues/book.ts";
import { issuesPackage } from "../packages/issues/issues.ts";
import { deepPrompt } from "../packages/node/deepReview.ts";

test("R50 原件缺失、档案截断或跨候选复用时不生成评审材料，不以标题代验", () => {
  const dir = mkdtempSync(join(tmpdir(), "xw-review-material-"));
  try {
    const binding = { series: "audit", candidateId: "candidate", oid: "a".repeat(40), node: "local", root: dir, requirements: ["保留单位"] };
    const goal = sealMaterial(binding, "说明".repeat(80) + "禁止改动共享协议");
    const task: ReviewTask = { cwd: dir, scope: [], files: [], before: [], deep: { series: binding.series, goal },
      candidateId: binding.candidateId, requirements: binding.requirements, oid: binding.oid,
      repository: { root: dir, commonDir: dir, gitDir: dir, objectFormat: "sha1" },
      link: { nodeId: binding.node, deliveryId: "d", attemptId: "a", jobRef: "J1", rev: 1 } };
    expect(() => basisOf({ original: "" } as Parameters<typeof basisOf>[0])).toThrow(/材料缺失/);
    expect(() => deepPrompt({ ...task, deep: { series: binding.series, goal: goal.slice(0, -1) } }, dir)).toThrow(/材料/);
    expect(() => deepPrompt({ ...task, candidateId: "another" }, dir)).toThrow(/材料/);
    expect(deepPrompt(task, dir)).toContain("review.txt");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R50 已收到独立评审后原卡发生改版，不能用旧意见派作者或验收", async () => {
  const shop = await openShop({ readOnly: true, review: job => job.step({ thread: "原评审", said: "需要核实单位" }),
    ai({ repo, ran }) { ran(); repo.edit(); return "提交：" + repo.commit("补单位", "export.txt"); } });
  try {
    const dir = join(shop.dir, "board"), now = () => shop.b.clock.now(), home = () => shop.dir;
    const board = issuesPackage({ dir, now, home, own: () => undefined }), { core } = shop.b;
    core.plug(board);
    await board.page!.press({ act: "create", project: "~/repo", goal: "核实单位", queue: true });
    const v = await shop.done();
    shop.changes().check({ deliveryId: v.deliveryId, attemptId: v.attemptId, candidateId: v.candidateId, rev: v.rev, review: "deep",
      items: v.requirements.map(r => ({ requirementId: r.id, verdict: "pass", reason: "已检查", refs: v.evidence.map(e => e.id) })) }, v.attemptId);
    await shop.until(() => expect(shop.now()?.verdict?.awaitingReview).toBe(true));
    const mail = core.store.get<Mail>("select * from inbox where key=?", "change-review:" + v.attemptId + ":" + shop.now()!.verdict!.reviewId)!;
    const turn = await shop.b.turn("result", mail.body);
    turn.mails = [mail];
    const book = new Book(dir, now, home);
    book.set(1, { rev: 2, body: "已改为只读核实，不再补做" });
    for (const decision of ["repair", "accept"])
      expect(() => shop.changes().decideReview({ decision, reason: "第一版意见" }, turn)).toThrow(/变了|核对/);
    expect(shop.asks).toHaveLength(1);
    expect(shop.now()?.phase).toBe("checking");
    expect(board.reportIssue!(1)?.rev).toBe(2);
  } finally { await shop.close(); }
});
