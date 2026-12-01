/**
 * ADR-XW-0101 第 5 节：采纳即授权。
 *
 * 授权只由用户在候选卡上点「留下」写入，绑定技能 key、revision 与 actions.json 摘要。
 * 读取时（分拣列技能、执行 skill.run）一律按已安装技能的当前状态重新核对：技能停用、卸载、换了版本、
 * 文件被改或清单变了，授权都视为无效。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { currentSkillRevision, readSkillCatalog, revisionPath, validateManagedSkill } from "../managedStore.ts";
import type { ManagedSkill } from "../managedTypes.ts";
import { parseSkillActions, SKILL_ACTIONS_FILE, skillActionsDigest, type SkillActions } from "./skillActions.ts";
import { bt } from "../../i18n/text.ts";

export type SkillGrantRecord = {
  skill_key: string; skill_id: string; revision: string; actions_digest: string; candidate_id: string;
  granted_by: string; granted_at: string; revoked_at: string; revoked_reason: string;
};

export type BusinessSkill = { skill: ManagedSkill; grant: SkillGrantRecord; actions: SkillActions; digest: string; directory: string };

export function writeSkillGrant(db: RunnerDatabase, input: Omit<SkillGrantRecord, "granted_at" | "revoked_at" | "revoked_reason">, now = new Date()): SkillGrantRecord {
  db.sqlite.run(`insert into pi_skill_grants(skill_key,skill_id,revision,actions_digest,candidate_id,granted_by,granted_at,revoked_at,revoked_reason)
    values(?,?,?,?,?,?,?,'','')
    on conflict(skill_key) do update set skill_id=excluded.skill_id, revision=excluded.revision, actions_digest=excluded.actions_digest,
      candidate_id=excluded.candidate_id, granted_by=excluded.granted_by, granted_at=excluded.granted_at, revoked_at='', revoked_reason=''`,
  [input.skill_key, input.skill_id, input.revision, input.actions_digest, input.candidate_id, input.granted_by, now.toISOString()]);
  return getSkillGrant(db, input.skill_key)!;
}

export function revokeSkillGrant(db: RunnerDatabase, skillKey: string, reason: string, now = new Date()): void {
  db.sqlite.run("update pi_skill_grants set revoked_at=?, revoked_reason=? where skill_key=? and revoked_at=''", [now.toISOString(), reason.slice(0, 200), skillKey]);
}

export function getSkillGrant(db: RunnerDatabase, skillKey: string): SkillGrantRecord | null {
  return db.sqlite.query<SkillGrantRecord, [string]>("select * from pi_skill_grants where skill_key=?").get(skillKey) ?? null;
}

export function listSkillGrants(db: RunnerDatabase): SkillGrantRecord[] {
  return db.sqlite.query<SkillGrantRecord, []>("select * from pi_skill_grants where revoked_at='' order by granted_at desc").all();
}

/** 读已安装技能当前版本的 actions.json（不校验整树摘要；执行前用 verifiedBusinessSkill）。 */
export function readInstalledSkillActions(stateDir: string, skill: ManagedSkill): { actions: SkillActions; digest: string; directory: string } | null {
  const directory = revisionPath(stateDir, currentSkillRevision(skill));
  let text: string;
  try { text = readFileSync(join(directory, SKILL_ACTIONS_FILE), "utf8"); } catch { return null; }
  try {
    const actions = parseSkillActions(text);
    return { actions, digest: skillActionsDigest(actions), directory };
  } catch { return null; }
}

/** 已授权、且授权仍与当前安装一致的业务技能（分拣列清单用；同步、不做整树校验）。 */
export function authorizedBusinessSkills(db: RunnerDatabase): BusinessSkill[] {
  const stateDir = dirname(db.path);
  let skills: ManagedSkill[];
  try { skills = readSkillCatalog(stateDir).skills; } catch { return []; }
  const result: BusinessSkill[] = [];
  for (const grant of listSkillGrants(db)) {
    const skill = skills.find((item) => item.key === grant.skill_key);
    if (!skill || !skill.enabled || skill.revision !== grant.revision) continue;
    const installed = readInstalledSkillActions(stateDir, skill);
    if (!installed || installed.digest !== grant.actions_digest) continue;
    result.push({ skill, grant, ...installed });
  }
  return result;
}

/** 执行前的完整核对：在 authorizedBusinessSkills 之上再校验技能目录的整树摘要。 */
export async function verifiedBusinessSkill(db: RunnerDatabase, skillKey: string): Promise<BusinessSkill> {
  const found = authorizedBusinessSkills(db).find((item) => item.skill.key === skillKey);
  if (!found) throw new Error(bt("b.skills.business.skillGrants.1"));
  await validateManagedSkill(dirname(db.path), found.skill);
  return found;
}

/** 这条消息的发送人或会话在不在技能的触发范围内（第 8 节第 1 条）。 */
export function skillTriggerMatches(actions: SkillActions, input: { source: string; chat_id: number; sender_keys: string[] }): boolean {
  if (actions.trigger.chats.some((chat) => chat.id === input.chat_id)) return true;
  return actions.trigger.people.some((person) => person.source === input.source && input.sender_keys.includes(person.sender_key));
}
