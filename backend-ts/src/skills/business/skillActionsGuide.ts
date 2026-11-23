/**
 * 给玄武看的行动清单（actions.json）写法。skill_candidate_propose 的参数说明和对话 skills 手册共用这一份。
 *
 * 2026-11-19：写法原来只在 skill_candidate_propose 的参数说明里；那个工具不常驻，capability_search 只给 240 字简介，
 * 玄武要补派活时看不到格式，去翻源码，卡在 rg 的审批上。
 */
export const SKILL_ACTIONS_GUIDE_LINES = [
  "可选：行动清单 actions.json（xw.skill-actions.v1）。要让玄武以后按分拣自动出卡执行时才写。",
  "trigger.people 用 person_lookup / inbox_chat_read 查到的 {source, sender_key, label}，trigger.chats 用 {id: 收件箱会话 id, label}；至少写一个。",
  "params 每个都要 enum 或以 ^ 开头、$ 结尾的 pattern；commands 是 argv 模板（{参数} 占位，{skill_dir} 是技能目录），cwd 为绝对路径或 ~/ 开头；",
  "issues 是派给 coding agent 的任务（用户上线、改代码一般这样办）：{id, project: 写死的已登记项目 id, provider?: codex|claude, title, body, acceptance, start?: 默认 true}，",
  "模板只能用 {参数} 和 {output.<键>}，别把对方消息原文写进去；用户点执行卡才开工，放权自动时只出计划卡等用户点开始。",
  "replies 只能 to: requester，template 可用 {参数}、{output.<键>}（命令最后一行 JSON 输出）；limits 可写 on_duty_only、daily_cap。",
  "replies 只在命令跑完就算办完时起草。写了 issues 的技能派活时不起草回复（这时只是开工），任务做完后玄武再起草告诉对方，所以别写「已建任务」「交给 Codex」这种对方看不懂的回复，也别写任务号。",
  "commands、issues、replies 至少写一项。"
] as const;

export const SKILL_ACTIONS_EXAMPLE = JSON.stringify({
  schema_version: "xw.skill-actions.v1",
  trigger: { summary: "有人请我把页面部署到 Dev", people: [{ source: "<来源>", sender_key: "<发送人 key>", label: "<名字>" }], chats: [] },
  params: { page: { pattern: "^[A-Za-z0-9 ._-]{1,60}$" }, commit: { pattern: "^[0-9a-f]{7,40}$" } },
  issues: [{ id: "dev", project: "<已登记项目 id>", title: "将 {page} 更新 {commit} 部署到 Dev", body: "…", acceptance: "…" }]
});

/** 对话 skills 手册里的一段：怎么写清单、怎么修订已安装的技能。 */
export function skillActionsPlaybookSection(): string {
  return [
    "Business skill action list (actions.json) — write it this way:",
    ...SKILL_ACTIONS_GUIDE_LINES,
    `Example: ${SKILL_ACTIONS_EXAMPLE}`,
    "To change an installed business skill (add issues, fix steps), call skill_candidate_propose (find it with capability_search) with target_skill_key from skill_library_list, the full new skill_md and actions_json, and change_summary. It only makes a revision card; the user adopts it. Do not read Xuanwu's source code to learn this format."
  ].join("\n");
}
