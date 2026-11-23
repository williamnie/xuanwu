#!/usr/bin/env bun
/**
 * 给已安装的业务技能提一次修订，走玄武自己的修订流程（skill_candidate_propose 填 target_skill_key 的那条路）：
 * 建修订候选，再按「已留下技能的修订直接生效」采纳；授权和放权规则照旧，账本记一行「玄武改了技能」。
 *
 *   bun scripts/skill-revise.ts dump  --state-dir ~/.xuanwu --skill-key <key> --out <dir>
 *       把现在的 SKILL.md 和 actions.json 写到 <dir>，改好后用 apply。
 *   bun scripts/skill-revise.ts apply --state-dir ~/.xuanwu --skill-key <key> --skill-md <file> --actions-json <file> --summary "<改了什么>"
 *
 * apply 写主库，跑之前先备份数据库。<dir> 里是技能原文，放在仓库外。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDatabase } from "../src/db/database.ts";
import { readSkillCatalog } from "../src/skills/managedStore.ts";
import { createSkillCandidate, installedContent } from "../src/skills/business/skillCandidates.ts";
import { autoApplySkillRevision } from "../src/skills/business/skillAutoRevision.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    "state-dir": { type: "string" }, "skill-key": { type: "string" }, out: { type: "string" },
    "skill-md": { type: "string" }, "actions-json": { type: "string" }, summary: { type: "string" }
  }
});
const mode = positionals[0];
const stateDir = resolve((values["state-dir"] ?? "").replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
const key = values["skill-key"] ?? "";
if (!values["state-dir"] || !key || (mode !== "dump" && mode !== "apply")) {
  console.error("用法见文件开头注释");
  process.exit(2);
}

const db = await openDatabase({ stateDir });
const skill = readSkillCatalog(dirname(db.path)).skills.find(item => item.key === key);
if (!skill) throw new Error(`没有安装 key 为 ${key} 的技能`);

if (mode === "dump") {
  const out = resolve(values.out ?? "");
  if (!values.out) throw new Error("dump 要 --out");
  mkdirSync(out, { recursive: true });
  const current = installedContent(db, skill);
  writeFileSync(join(out, "SKILL.md"), current.skill_md);
  writeFileSync(join(out, "actions.json"), current.actions_json);
  console.log(`技能 ${skill.id} 版本 ${skill.revision} 已写到 ${out}`);
} else {
  const summary = (values.summary ?? "").trim();
  if (!values["skill-md"] || !values["actions-json"] || !summary) throw new Error("apply 要 --skill-md、--actions-json 和 --summary");
  const { candidate } = createSkillCandidate(db, {
    skill_id: skill.id, skill_md: readFileSync(values["skill-md"], "utf8"), actions_json: readFileSync(values["actions-json"], "utf8"),
    change_summary: summary, origin: "revision", kind: "revision", target_skill_key: key, evidence: [], conversation_id: ""
  });
  const applied = await autoApplySkillRevision(db, candidate.id);
  console.log(JSON.stringify({ candidate_id: candidate.id, ...applied }));
  if (!applied.applied) process.exit(1);
}
