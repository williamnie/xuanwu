import { describe, expect, test } from "bun:test";
import { briefDue } from "../briefs/briefs.ts";
import { parseContactCommand } from "./contactCommand.ts";
import { DEFAULT_USER_SCHEDULE, isOnDuty, nextWorkStart, userQuietResumeAt, type UserSchedule } from "./userSchedule.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";

// 这些用例按 Asia/Shanghai 写的作息与时刻；用户未选时区时默认随服务器时区。
useProcessTimeZone("Asia/Shanghai");

// TD-6 C1：作息边界（跨午夜、非工作日），C3：指令解析，C5：3 小时不补发。全部为构造数据。
// 默认时区 Asia/Shanghai（UTC+8）。2026-11-02 是周一，2026-11-06 是周五，2026-11-07 是周六。
const at = (iso: string) => new Date(iso);
const SH = (local: string) => new Date(`${local}+08:00`);

describe("user schedule boundaries", () => {
  const schedule = DEFAULT_USER_SCHEDULE;

  test("work start is inclusive and work end is exclusive", () => {
    expect(isOnDuty(schedule, SH("2026-11-02T08:59:59"))).toBe(false);
    expect(isOnDuty(schedule, SH("2026-11-02T09:00:00"))).toBe(true);
    expect(isOnDuty(schedule, SH("2026-11-02T18:59:59"))).toBe(true);
    expect(isOnDuty(schedule, SH("2026-11-02T19:00:00"))).toBe(false);
  });

  test("non-workdays are off duty all day and resume on the next workday", () => {
    expect(isOnDuty(schedule, SH("2026-11-07T10:00:00"))).toBe(false);
    expect(isOnDuty(schedule, SH("2026-11-08T12:00:00"))).toBe(false);
    // 周六中午 → 下周一 09:00
    expect(nextWorkStart(schedule, SH("2026-11-07T12:00:00"))).toBe(SH("2026-11-09T09:00:00").toISOString());
    // 周五下班后 → 下周一 09:00
    expect(userQuietResumeAt(schedule, SH("2026-11-06T19:30:00"))).toBe(SH("2026-11-09T09:00:00").toISOString());
    // 在班时不安静
    expect(userQuietResumeAt(schedule, SH("2026-11-06T10:00:00"))).toBe("");
  });

  test("an overnight shift belongs to the day it starts and crosses midnight", () => {
    const night: UserSchedule = { ...schedule, work_start: "22:00", work_end: "06:00" };
    expect(isOnDuty(night, SH("2026-11-06T23:30:00"))).toBe(true); // 周五晚
    expect(isOnDuty(night, SH("2026-11-07T05:59:00"))).toBe(true); // 周五的班延续到周六清晨
    expect(isOnDuty(night, SH("2026-11-07T06:00:00"))).toBe(false);
    expect(isOnDuty(night, SH("2026-11-07T23:00:00"))).toBe(false); // 周六不是工作日，不开新班
    expect(isOnDuty(night, SH("2026-11-02T03:00:00"))).toBe(false); // 周一凌晨：周日没有班
    expect(nextWorkStart(night, SH("2026-11-07T06:00:00"))).toBe(SH("2026-11-09T22:00:00").toISOString());
  });

  test("time zone is honoured", () => {
    const utc: UserSchedule = { ...schedule, timezone: "UTC" };
    expect(isOnDuty(utc, at("2026-11-02T09:30:00Z"))).toBe(true);
    expect(isOnDuty(schedule, at("2026-11-02T09:30:00Z"))).toBe(true); // 17:30 上海
    expect(isOnDuty(schedule, at("2026-11-02T11:30:00Z"))).toBe(false); // 19:30 上海
  });

  test("no workdays means never on duty and no resume time", () => {
    const none: UserSchedule = { ...schedule, workdays: [] };
    expect(isOnDuty(none, SH("2026-11-02T10:00:00"))).toBe(false);
    expect(nextWorkStart(none, SH("2026-11-02T10:00:00"))).toBe("");
  });
});

describe("contact command parsing", () => {
  test("approve and reject words, optional #, and 以后自动", () => {
    for (const text of ["批准 12", "同意12", "通过 #12", "可以 12", "ok 12", "OK #12", "  批准 12  "]) {
      expect(parseContactCommand(text)).toEqual({ approve: true, shortNo: 12, always: false });
    }
    for (const text of ["驳回 12", "拒绝 12", "不行 #12", "不要 12"]) {
      expect(parseContactCommand(text)).toEqual({ approve: false, shortNo: 12, always: false });
    }
    expect(parseContactCommand("批准 12 以后自动")).toEqual({ approve: true, shortNo: 12, always: true });
    expect(parseContactCommand("批准 12 以后同类自动")).toEqual({ approve: true, shortNo: 12, always: true });
    for (const text of ["已处理 12", "处理了 #12", "做完了12", "已完成 12", "搞定 12", "搞定了 12"]) {
      expect(parseContactCommand(text)).toEqual({ approve: false, shortNo: 12, always: false, handled: true });
    }
    // 界面语言是英文时提示写的是英文指令，同样要认。
    expect(parseContactCommand("approve 12")).toEqual({ approve: true, shortNo: 12, always: false });
    expect(parseContactCommand("Approve #12 always")).toEqual({ approve: true, shortNo: 12, always: true });
    expect(parseContactCommand("reject 12")).toEqual({ approve: false, shortNo: 12, always: false });
    expect(parseContactCommand("done 12")).toEqual({ approve: false, shortNo: 12, always: false, handled: true });
    expect(parseContactCommand("已处理 0")).toBeNull();
    expect(parseContactCommand("已处理 12 吧")).toBeNull();
  });

  test("the whole message must match, otherwise it is ordinary chat for Pi", () => {
    for (const text of ["批准", "批准 12 吧", "帮我批准 12", "批准 12，顺便看下 13", "批准 abc", "approve 12 please", "批准 0", "驳回 12 以后自动", "reject 12 always", ""]) {
      expect(parseContactCommand(text)).toBeNull();
    }
  });
});

describe("brief schedule (5.3)", () => {
  const schedule = DEFAULT_USER_SCHEDULE;

  test("due at the clock on workdays, not before", () => {
    expect(briefDue("morning", schedule, SH("2026-11-02T08:44:00"), null)).toBe(false);
    expect(briefDue("morning", schedule, SH("2026-11-02T08:45:00"), null)).toBe(true);
    expect(briefDue("evening", schedule, SH("2026-11-02T19:15:00"), null)).toBe(true);
    expect(briefDue("morning", schedule, SH("2026-11-07T08:45:00"), null)).toBe(false); // 周六
  });

  test("not sent again once sent after today's clock", () => {
    expect(briefDue("morning", schedule, SH("2026-11-02T09:00:00"), { created_at: SH("2026-11-02T08:45:30").toISOString() })).toBe(false);
    expect(briefDue("morning", schedule, SH("2026-11-02T09:00:00"), { created_at: SH("2026-10-30T08:45:30").toISOString() })).toBe(true);
  });

  test("more than 3 hours late is never caught up (no stale evening brief after a night off)", () => {
    expect(briefDue("morning", schedule, SH("2026-11-02T11:45:00"), null)).toBe(true);
    expect(briefDue("morning", schedule, SH("2026-11-02T11:45:01"), null)).toBe(false);
    expect(briefDue("evening", schedule, SH("2026-11-02T22:16:00"), null)).toBe(false);
    // 第二天早上开机：昨晚的晚报不补发
    expect(briefDue("evening", schedule, SH("2026-11-03T08:00:00"), null)).toBe(false);
  });

  test("null clock disables that brief", () => {
    expect(briefDue("evening", { ...schedule, evening_brief: null }, SH("2026-11-02T19:20:00"), null)).toBe(false);
  });
});
