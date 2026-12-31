import { expect, test } from "bun:test";
import { planReply } from "../communication/replies/index.ts";
import { deliveryFact, evidenceOf, makeChat, makeDecision, sample } from "../communication/replies/testHelpers.ts";
import { mengHaoAt } from "./mengHao.ts";

const testCommit = "9".repeat(40);
const targets = {
  A: deliveryFact,
  B: { ...deliveryFact, nativeId: "ci-b", attemptRef: "fixture:attempt:b", environment: "TEST",
    commit: testCommit, servedVersion: testCommit, ref: "fake-ci:b" },
};

// J157 原题补充。保持明确交付以及主脑归属不变，只替换通知目标和是否提及提交号。
for (const requestFor of ["A", "B"] as const) for (const told of ["B", "A"] as const) for (const sha of [false, true]) {
  test(`R49 需要 ${requestFor}，实际通知 ${told}，${sha ? "有" : "无"}版本号时按实际归属核销`, () => {
    const wanted = targets[requestFor], other = targets[requestFor === "A" ? "B" : "A"], seen = targets[told];
    const notice = makeChat({ nativeId: "e3", text: `${told} 已部署到 ${seen.environment}，请查看${sha ? "，版本 " + seen.commit : ""}` });
    const task = `把 ${requestFor} 分支部署到 ${wanted.environment}`;
    const facts = sample.facts.slice(0, 4).map(f => f.kind === "chat" && f.nativeId === "e1" ? { ...f, text: task } : f);
    const { snapshot, conversation } = mengHaoAt({ ...sample, facts: [...facts, wanted, other, notice] }, notice.receivedAt);
    snapshot.goal = task;
    const { request } = conversation;
    const decision = makeDecision(snapshot, request, {
      obligations: [], nextKind: "close",
      evidence: [request, evidenceOf(other), evidenceOf(wanted), evidenceOf(notice)],
      changes: [
        { request, purpose: "deliver_" + requestFor, proposal: "deliver", evidence: [evidenceOf(wanted)] },
        { request, purpose: "notify_" + requestFor, proposal: "notify", evidence: [evidenceOf(notice)] },
      ],
    });
    expect(planReply(snapshot, decision, conversation).status).toBe(told === requestFor ? "skip" : "clarify");
  });
}
