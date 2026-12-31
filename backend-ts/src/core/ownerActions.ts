import type { Gate } from "./gate.ts";
import type { GrantSpec, Pending } from "./gateRows.ts";
import { grantPeople } from "./grantSender.ts";
import type { Action } from "./package.ts";
import { fixed, type Translate } from "./words.ts";

export function permission(row: Pending, action: Action | undefined, t: Translate): string {
  const args = Object.entries(JSON.parse(row.args) as Record<string, string>).map(([key, value]) =>
    `${key}=${action?.show?.(key, value, t) ?? value}`).join(t("，"));
  const state = { on: t("生效中"), paused: t("暂停了"), off: t("关掉了"), card: t("等主人点"), late: t("没点，过期了"), void: t("没生效，收起了") }[row.state] ?? row.state;
  if (row.kind === "ban") return t("G{0} 禁止：{1}（{2}），{3}", row.id, row.action, args || t("全部"), state);
  const spec = JSON.parse(row.spec) as GrantSpec;
  const each = { day: t("每天"), week: t("每周"), month: t("每月") }[spec.period];
  const money = spec.amount_total === undefined ? "" : t("，单次不超过 {0}、{1}一共不超过 {2}", spec.amount_max!, each, spec.amount_total);
  return t("G{0} 长期授权（{1}）：{2} 可以触发 {3}（{4}），{5}最多 {6} 次{7}，到 {8}，{9}", row.id, spec.why, grantPeople(spec, t), row.action, args, each, spec.times, money, spec.until, state);
}

/** 关口的核对、回执和眼前情况仍用原文。只给对话下面的记录生成短句。 */
export function ownerAction(gate: Gate, row: Pending, t: Translate, now: number): string {
  const left = Math.max(0, Math.ceil(((row.due_at ?? now) - now) / 1000));
  const states: Record<string, string> = {
    card: t("等你点"), started: t("在做了"), done: row.action === "job_code" ? t("已安排") : t("做成了"), failed: t("没做成"), unclear: t("结果不清楚"),
    void: t("取消了"), late: t("过了时间，没有做"), agreed: t("已安排"), waiting: t("已安排"),
    counting: row.held ? t("按住了") : left ? t("倒数中，{0} 秒后开始，可以取消", left) : t("马上开始"),
  };
  return `A${row.id} ${t("{0}：{1}", gate.preview(row, t), states[row.state] ?? row.state)}`;
}

export function ownerNote(row: Pending, t: Translate): string {
  if (row.kind === "standing" || !row.note) return row.note;
  return row.note.split("；").map(part => {
    const duplicate = /^A(\d+) 做过一次，结果不明，再做可能会重复$/.exec(part);
    if (duplicate) return t("A{0} 做过一次，结果不明，再做可能会重复", duplicate[1]);
    const before = /^一模一样的动作 (.+) 做成过一次$/.exec(part);
    if (before) return t("一模一样的动作 {0} 做成过一次", before[1].replace(/ 周. /, " "));
    const grant = /^按长期授权 G(\d+)$/.exec(part);
    if (grant) return t("按长期授权 G{0}", grant[1]);
    const stale = /^(.*) (\d{4}-\d\d-\d\d) 周. (\d\d:\d\d) 说的，隔太久了，不按长期授权 G(\d+) 直接做$/.exec(part);
    if (stale) return t("{0} {1} 说的，隔太久了，不按长期授权 G{2} 直接做", stale[1], stale[2] + " " + stale[3], stale[4]);
    return fixed(t, part);
  }).join(t("；"));
}
