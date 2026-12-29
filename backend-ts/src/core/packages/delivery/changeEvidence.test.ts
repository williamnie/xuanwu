import { expect, test } from "bun:test";
import { Refused } from "../../turn.ts";
import { inspectFailure, type InspectReason } from "../node/deliveryWire.ts";
import { viewFacts } from "./changeEvidence.ts";
import { factsText, handedOver } from "./handover.ts";
import { fakeHandover } from "./handoverFixture.ts";

const said = (reason: InspectReason) => {
  try { viewFacts(inspectFailure({ v: 1, probeId: "p", nodeId: "local", kind: "local" }, reason)); }
  catch (error) {
    expect(error).toBeInstanceOf(Refused);
    return (error as Error).message;
  }
  throw new Error("不该放行");
};

test("工作区没核对上时，说得出是哪种原因", () => {
  const reasons: InspectReason[] = ["offline", "unsupported", "denied", "notGit", "ambiguous", "missingObject", "changed", "tooLarge", "timeout", "unknown"];
  expect(new Set(reasons.map(said)).size).toBe(reasons.length);
  expect(said("tooLarge")).toContain("太多");
  expect(said("timeout")).toContain("超时");
  expect(said("changed")).toContain("变了");
  expect(said("notGit")).toBe("这里没有可核对的 Git 版本");
});

test("升级以前开的工没记目录里有什么：照样认得出提交，不乱说哪些文件是谁改的", () => {
  const A = "a".repeat(40), B = "b".repeat(40), repository = { root: "/r", gitDir: "/r/.git", commonDir: "/r/.git", branch: "refs/heads/main", objectFormat: "sha1" as const };
  const start = { ...repository, head: A, hasRemote: false, dirty: [] };
  const seen = fakeHandover(repository, [{ oid: A }, { oid: B, subject: "写明单位", paths: ["export.txt"] }], { base: A }, { loose: [{ path: "notes.txt", at: 5, size: 1 }], looseTotal: 1 });
  const got = handedOver({ start, seen, said: `好了\n提交：${B}`, branch: repository.branch });
  expect(got).toMatchObject({ head: B, paths: ["export.txt"], commits: [{ oid: B }] });
  expect(got.leftovers).toBeUndefined();
  expect(factsText(got, start, "~/r")).not.toContain("notes.txt");
});
