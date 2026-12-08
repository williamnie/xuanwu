import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ADR = resolve(import.meta.dir, "../../../docs/architecture/xuanwu/0057-release-research-migrate-workflows.md");

describe("Release, Research, and Migrate Workflows", () => {

  test("locks source of truth, compatibility, rollback, and final deletion gates in the canonical ADR", () => {
    const adr = readFileSync(ADR, "utf8");
    for (const phrase of [
      "workflow:release@1",
      "workflow:research@1",
      "workflow:migrate@1",
      "P04 Evidence",
      "P05 Handoff",
      "source repository 是唯一 source of truth",
      "双写：0",
      "双读：仅 bounded validation window",
      "release rollback",
      "最终删除门禁"
    ]) expect(adr).toContain(phrase);
  });
});
