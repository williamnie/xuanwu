import type { SqlMigration } from "../migrations.ts";

/**
 * ADR-XW-0101：业务技能。
 *
 * - pi_skill_candidates：候选技能（用户在对话里要求总结、或玄武从分拣里发现）。候选本身是一张
 *   `skill.candidate.adopt` 提案，留下 / 删除 / 讨论都走提案；这里记来源、依据、模式键与最终结局。
 * - pi_skill_grants：采纳即授权。授权绑定技能 key、revision 与 actions.json 摘要，任一变化都失效。
 */
export const piSkillBusinessMigration: SqlMigration = {
  id: "136_pi_skill_business",
  sql: `create table pi_skill_candidates (
    id text primary key,
    skill_id text not null check(length(trim(skill_id)) > 0),
    kind text not null default 'new' check(kind in ('new','revision')),
    target_skill_key text not null default '',
    origin text not null check(origin in ('user','discovery','revision')),
    pattern_key text not null default '',
    proposal_id text not null,
    conversation_id text not null default '',
    evidence_json text not null default '[]' check(json_valid(evidence_json) and json_type(evidence_json)='array'),
    status text not null default 'draft' check(status in ('draft','kept','deleted','archived')),
    created_at text not null,
    updated_at text not null,
    decided_at text not null default ''
  );
  create index idx_pi_skill_candidates_status on pi_skill_candidates(status, created_at);
  create index idx_pi_skill_candidates_pattern on pi_skill_candidates(pattern_key, status);
  create index idx_pi_skill_candidates_proposal on pi_skill_candidates(proposal_id);
  create table pi_skill_grants (
    skill_key text primary key,
    skill_id text not null,
    revision text not null,
    actions_digest text not null,
    candidate_id text not null default '',
    granted_by text not null,
    granted_at text not null,
    revoked_at text not null default '',
    revoked_reason text not null default ''
  );`
};
