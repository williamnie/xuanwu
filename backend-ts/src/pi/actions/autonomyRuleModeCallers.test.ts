import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// TD-3 第 6 节：只有用户的操作能改 mode。写 mode 的仓库函数只能由 piAutonomyDecisions.ts 调用，
// 而 piAutonomyDecisions.ts 里改 mode 的函数只能从 HTTP 处理器（src/http/）调用。Pi、分拣、记忆、插件都不行。
const ROOT = join(import.meta.dir, "../../..");
const REPOSITORY = "src/db/repositories/pi/autonomyRules.ts";
const DECISIONS = "src/http/pi/piAutonomyDecisions.ts";
const MODE_WRITERS = ["setAutonomyRuleMode", "upsertAutonomyRuleMode", "resetAutonomyRulesToAsk"];
const DECISION_MODE_WRITERS = [
  "grantInboxApproveAlways", "changeAutonomyRuleMode", "resetAllInboxAutonomy", "flagInboxAutoAction",
  "respondInboxAutonomySuggestion", "applyInboxRejection", "applyInboxProposalRejection", "revertSkillRuleAfterFailure",
  "grantAdoptedSkillAutonomy"
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$|\.cases[.-]|cases-|testFixture|testSupport/.test(name) ? [path] : [];
  });
}

function callers(names: string[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const file of sourceFiles(join(ROOT, "src"))) {
    const text = readFileSync(file, "utf8");
    const used = names.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
    if (used.length) result.set(relative(ROOT, file), used);
  }
  return result;
}

describe("autonomy rule mode writers", () => {
  test("repository mode writers are only used by the HTTP decision module", () => {
    const files = [...callers(MODE_WRITERS).keys()].sort();
    expect(files).toEqual([REPOSITORY, DECISIONS].sort());
  });

  test("decision-module mode writers are only reachable from HTTP handlers", () => {
    const offenders = [...callers(DECISION_MODE_WRITERS).keys()].filter((file) => !file.startsWith("src/http/"));
    expect(offenders).toEqual([]);
  });

  test("Pi, triage, memory and plugin code never import the rule repository's writers or the decision module", () => {
    const forbidden = ["src/pi/", "src/plugins/", "src/integrations/", "src/skills/"];
    const offenders = [...callers([...MODE_WRITERS, "piAutonomyDecisions"]).keys()].filter((file) => forbidden.some((prefix) => file.startsWith(prefix)));
    expect(offenders).toEqual([]);
  });
});
