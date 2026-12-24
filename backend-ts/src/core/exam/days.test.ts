import { expect, test } from "bun:test";
import { mentionsDay } from "./days.ts";

test("认得出说的是哪一天", () => {
  const said = new Date("2027-03-16T09:00"); // 周二
  for (const text of ["3月20日晚上合适", "03-20 晴", "20号可以", "周六晚上", "星期六"]) expect(mentionsDay(text, "2027-03-20", said)).toBe(true);
  for (const text of ["3月2日", "周五", "12月20日", "明晚", "120号", "2027-03-02"]) expect(mentionsDay(text, "2027-03-20", said)).toBe(false);
  expect(mentionsDay("明晚就行", "2027-03-17", said)).toBe(true);
  expect(mentionsDay("今晚就行", "2027-03-16", said)).toBe(true);
  expect(mentionsDay("周六晚上", "2027-03-27", said)).toBe(false);
});
