import { expect, test } from "bun:test";
import { Refused } from "../../turn.ts";
import { inspectFailure, type InspectReason } from "../node/deliveryWire.ts";
import { viewFacts } from "./changeEvidence.ts";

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
