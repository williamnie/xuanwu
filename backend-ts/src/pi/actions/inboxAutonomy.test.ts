import { describe, expect, test } from "bun:test";
import type { AutonomyRuleRecord } from "../../db/repositories/pi/autonomyRules.ts";
import {
  decideInboxAutonomy, isInboxAutonomySensitive, type InboxAutonomyAction, type InboxAutonomyContext
} from "./inboxAutonomy.ts";
import { zonedDayStart } from "./inboxAutonomySettings.ts";

// TD-3 5.1：判定顺序每一行一个测试。全部为构造数据。
function rule(id: number, scope: AutonomyRuleRecord["scope_kind"], mode: AutonomyRuleRecord["mode"], explicit = true): AutonomyRuleRecord {
  return {
    id, action_type: "reminder.create", source: "demo-im", scope_kind: scope, scope_key: scope === "source" ? "" : `${scope}-key`,
    origin: "external", mode, label: "", streak: 0, approved_count: 0, rejected_count: 0, auto_runs: 0, suggested_at: "",
    memory_item_id: "", updated_by: explicit ? "owner" : "", updated_at: "2026-11-01T00:00:00.000Z"
  };
}

const ACTION: InboxAutonomyAction = { action_type: "reminder.create", risk: "low", texts: ["明早九点交周报"] };
const AUTO_CHAT: InboxAutonomyContext = {
  settings: { enabled: true, daily_cap: 30 }, auto_runs_today: 0, rules: { chat: rule(1, "chat", "auto"), person: null, source: null }
};

describe("decideInboxAutonomy (TD-3 5.1)", () => {
  test("row 1: master switch off asks even when a rule is auto", () => {
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, settings: { enabled: false, daily_cap: 30 } }))
      .toEqual({ result: "ask", reason: "autonomy_disabled", rule_id: 0, matched_rule_ids: [1] });
  });

  test("row 2: actions outside the releasable list are locked to ask", () => {
    for (const actionType of ["message.reply_send", "message.reply_draft", "calendar.create", "issue.enqueue", "unknown.action"]) {
      expect(decideInboxAutonomy({ ...ACTION, action_type: actionType }, AUTO_CHAT).reason).toBe("action_locked_to_ask");
    }
    // issue.create 只有 triage 状态可放开
    expect(decideInboxAutonomy({ ...ACTION, action_type: "issue.create", issue_status: "todo" }, AUTO_CHAT).reason).toBe("action_locked_to_ask");
    expect(decideInboxAutonomy({ ...ACTION, action_type: "issue.create", issue_status: "triage" }, {
      ...AUTO_CHAT, rules: { chat: { ...rule(1, "chat", "auto"), action_type: "issue.create" }, person: null, source: null }
    }).result).toBe("auto");
  });

  test("row 3: high risk or sensitive content asks", () => {
    expect(decideInboxAutonomy({ ...ACTION, risk: "high" }, AUTO_CHAT).reason).toBe("sensitive_or_high_risk");
    for (const text of ["帮我转账 500", "验证码是 1234", "把合同发我", "报价单", "开发票", "离职手续", "薪资调整", "force-push 一下"]) {
      expect(decideInboxAutonomy({ ...ACTION, texts: [text] }, AUTO_CHAT).reason).toBe("sensitive_or_high_risk");
    }
    expect(isInboxAutonomySensitive("明早九点交周报")).toBe(false);
  });

  test("row 4: off duty asks for actions in the off-duty ask list", () => {
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, off_duty: true, off_duty_ask_actions: ["reminder.create"] }).reason).toBe("off_duty");
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, off_duty: true, off_duty_ask_actions: ["issue.create"] }).result).toBe("auto");
    // TD-6 4.3：第一版"下班改为问"列表为空，下班照常自动执行已放开的类别。
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, off_duty: true }).result).toBe("auto");
  });

  test("row 5: daily cap reached asks", () => {
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, auto_runs_today: 30 }).reason).toBe("daily_cap_reached");
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, auto_runs_today: 29 }).result).toBe("auto");
  });

  test("row 6: deny at any level wins, even over a more specific auto", () => {
    const decision = decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: rule(1, "chat", "auto"), person: null, source: rule(3, "source", "deny") } });
    expect(decision).toEqual({ result: "deny", reason: "rule_deny", rule_id: 3, matched_rule_ids: [1, 3] });
  });

  test("row 7: the most specific explicit rule decides (chat > person > source)", () => {
    // 整个来源放开、某个会话收回
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: rule(1, "chat", "ask"), person: null, source: rule(3, "source", "auto") } }))
      .toEqual({ result: "ask", reason: "rule_ask", rule_id: 1, matched_rule_ids: [1, 3] });
    // 系统自动建的会话级计数行（updated_by 为空）不算显式，来源级 auto 生效
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: rule(1, "chat", "ask", false), person: null, source: rule(3, "source", "auto") } }))
      .toEqual({ result: "auto", reason: "rule_auto", rule_id: 3, matched_rule_ids: [1, 3] });
    // 人级比来源级具体
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: null, person: rule(2, "person", "auto"), source: rule(3, "source", "ask") } }))
      .toMatchObject({ result: "auto", rule_id: 2 });
    expect(decideInboxAutonomy(ACTION, AUTO_CHAT)).toEqual({ result: "auto", reason: "rule_auto", rule_id: 1, matched_rule_ids: [1] });
  });

  test("row 8: otherwise ask", () => {
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: null, person: null, source: null } }))
      .toEqual({ result: "ask", reason: "rule_ask", rule_id: 0, matched_rule_ids: [] });
    expect(decideInboxAutonomy(ACTION, { ...AUTO_CHAT, rules: { chat: rule(1, "chat", "ask", false), person: null, source: null } }))
      .toEqual({ result: "ask", reason: "rule_ask", rule_id: 0, matched_rule_ids: [1] });
  });

  test("zonedDayStart returns local midnight in UTC", () => {
    expect(zonedDayStart(new Date("2026-11-01T15:30:00.000Z"), "Asia/Shanghai").toISOString()).toBe("2026-10-31T16:00:00.000Z");
    expect(zonedDayStart(new Date("2026-11-01T16:30:00.000Z"), "Asia/Shanghai").toISOString()).toBe("2026-11-01T16:00:00.000Z");
    expect(zonedDayStart(new Date("2026-11-01T03:00:00.000Z"), "UTC").toISOString()).toBe("2026-11-01T00:00:00.000Z");
  });
});
