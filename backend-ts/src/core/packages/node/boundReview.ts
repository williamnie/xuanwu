import type { ReviewReceipt, ReviewTask } from "../delivery/reviewTypes.ts";
import type { CandidateFacts, InspectResult } from "./deliveryWire.ts";
import { isReviewStart, type ReviewStart } from "./deliveryReviewWire.ts";
import { verifyLocalReview } from "./reviewOrigin.ts";
import { checkDeepReview, type ReviewAccess } from "./deepReviewTarget.ts";

const messages = {
  offline: "那台电脑没连着", unsupported: "这台电脑暂时不能只读核对这个仓库", denied: "这个位置或文件不让看",
  notGit: "这里没有 Git 仓库", ambiguous: "提交号对不上唯一对象", missingObject: "缺少这版的提交、文件或对象",
  changed: "取证时仓库变了", tooLarge: "要看的材料太多，请缩小文件范围", timeout: "这次没等到取证回话", unknown: "这次没能核实版本",
};

/** 在执行机开工前校验仓库和权限。深度评审取精确提交范围，按文件评审仍只读选定材料。 */
export async function startBoundReview(input: ReviewStart, inspect: (ask: unknown) => Promise<InspectResult>,
  run: (task: ReviewTask) => ReviewReceipt, access: ReviewAccess, local?: ReviewTask["localReviewer"]): Promise<ReviewReceipt> {
  const { link, candidateId, cwd, repository, oid, base, requirements, requestedAgent, authorAgent, block, scope } = input;
  const ask = { v: 1, deliveryId: link.deliveryId, rev: link.rev, attemptId: link.attemptId, candidateId, nodeId: link.nodeId, cwd, block, kind: "candidate", paths: scope, allowMissing: true };
  const fail = (reason: string): ReviewReceipt => ({ link, state: "failed", reason });
  if (local && !input.deep) return fail("只能接回独立只读评审");
  if (!input.plainReview) return fail("请先更新中枢再发起评审");
  if (input.deep) {
    if (!isReviewStart(input)) return fail("深度评审的参数不正确");
    const verified = await checkDeepReview(input, access);
    if ("reason" in verified) return fail(messages[verified.reason]);
    const task = { link, candidateId, cwd, repository, oid, base, scope, files: [], before: [], requirements, requestedAgent, authorAgent, deep: input.deep, ...verified };
    if (local && !await verifyLocalReview(access.home, task, local).catch(() => false))
      return fail("无法核实指定会话的仓库、只读权限、Issue 或评审版本，没有另开会话");
    return run(local ? { ...task, localReviewer: local } : task);
  }
  const matches = (facts: CandidateFacts, sha: string, files: ReviewStart["files"]) =>
    facts.oid === sha && facts.root === repository.root && facts.gitDir === repository.gitDir
    && facts.commonDir === repository.commonDir && facts.objectFormat === repository.objectFormat
    && facts.files.length === files.length && files.every(({ path, mode, blob }, i) =>
      facts.files[i].path === path && facts.files[i].mode === mode && facts.files[i].blob === blob);
  const candidate = await inspect({ ...ask, oid });
  if (!candidate.ok) return fail(messages[candidate.reason]);
  if (candidate.kind !== "candidate" || !matches(candidate.facts, oid, input.files)) return fail("选定提交的材料已经变了");
  let before: ReviewTask["before"] = [];
  if (base) {
    const previous = await inspect({ ...ask, oid: base });
    if (!previous.ok) return fail(messages[previous.reason]);
    if (previous.kind !== "candidate" || !matches(previous.facts, base, input.before)) return fail("比较基线的材料已经变了");
    before = previous.facts.files;
  } else if (input.before.length || candidate.facts.parents.length) return fail("这次评审缺少比较基线");
  if (scope.some(path => !candidate.facts.files.some(file => file.path === path) && !before.some(file => file.path === path))) return fail("有文件在两版都没有找到");
  return run({ link, candidateId, cwd, repository, oid, base, scope, files: candidate.facts.files, before, requirements, requestedAgent, authorAgent });
}
