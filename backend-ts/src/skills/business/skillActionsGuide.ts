import { bt } from "../../i18n/text.ts";
/**
 * 给玄武看的行动清单（actions.json）写法。skill_candidate_propose 的参数说明和对话 skills 手册共用这一份。
 *
 * 2026-11-19：写法原来只在 skill_candidate_propose 的参数说明里；那个工具不常驻，capability_search 只给 240 字简介，
 * 玄武要补派活时看不到格式，去翻源码，卡在 rg 的审批上。
 */
export const SKILL_ACTIONS_GUIDE_LINES = () => ([
  bt("b.skills.business.skillActionsGuide.1"),
  bt("b.skills.business.skillActionsGuide.2"),
  bt("b.skills.business.skillActionsGuide.conditions"),
  bt("b.skills.business.skillActionsGuide.triggers"),
  bt("b.skills.business.skillActionsGuide.3"),
  bt("b.skills.business.skillActionsGuide.4"),
  bt("b.skills.business.skillActionsGuide.5"),
  bt("b.skills.business.skillActionsGuide.6"),
  bt("b.skills.business.skillActionsGuide.7"),
  bt("b.skills.business.skillActionsGuide.8")
] as const);

export const SKILL_ACTIONS_EXAMPLE = () => (JSON.stringify({
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: bt("b.skills.business.skillActionsGuide.9"), people: [{ source: bt("b.skills.business.skillActionsGuide.10"), sender_key: bt("b.skills.business.skillActionsGuide.11"), label: bt("b.skills.business.skillActionsGuide.12") }], chats: [] },
  params: { page: { pattern: "^[A-Za-z0-9 ._-]{1,60}$" }, commit: { pattern: "^[0-9a-f]{7,40}$" } },
  issues: [{ id: "dev", project: bt("b.skills.business.skillActionsGuide.13"), title: bt("b.skills.business.skillActionsGuide.14"), body: "…", acceptance: "…" }]
}));

/** 对话 skills 手册里的一段：怎么写清单、怎么修订已安装的技能。 */
export function skillActionsPlaybookSection(): string {
  return [
    "Business skill action list (actions.json) — write it this way:",
    ...SKILL_ACTIONS_GUIDE_LINES(),
    `Example: ${SKILL_ACTIONS_EXAMPLE()}`,
    "To change an installed business skill (add issues, fix steps), call skill_candidate_propose (find it with capability_search) with target_skill_key from skill_library_list, the full new skill_md and actions_json, and change_summary. It only makes a revision card; the user adopts it. Do not read Xuanwu's source code to learn this format."
  ].join("\n");
}
