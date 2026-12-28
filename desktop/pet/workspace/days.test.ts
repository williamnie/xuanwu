import { expect, test } from "bun:test";
import { dayLabel, dayRows, mergeLines } from "./days.ts";

test("按中枢日期去重分页，今天只出现一次，跨年仍能识别昨天", () => {
  const rows = dayRows("2027-01-01", 82, [
    { day: "2026-12-31", count: 23 },
    { day: "2027-01-01", count: 1 },
    { day: "2026-12-30", count: 8 },
    { day: "2026-12-31", count: 23 },
  ]);
  expect(rows).toEqual([
    { day: "2027-01-01", count: 82 },
    { day: "2026-12-31", count: 23 },
    { day: "2026-12-30", count: 8 },
  ]);
  expect(dayLabel(rows[1].day, rows[0].day)).toBe("昨天");
  expect(dayLabel("2024-02-29", "2024-03-01")).toBe("昨天");
  expect(dayRows("2026-12-31", 0, [])).toEqual([]);
});
test("今天窗口只发最近 60 条时，补齐记录保留重复提问、回复和更新后的消息", () => {
  const all = Array.from({ length: 84 }, (_, i) => ({ id: i, at: Math.floor(i / 2), text: i % 2 ? "好" : "继续" }));
  const now = all.slice(-60);
  now[0] = { ...now[0], text: "内容更新" };
  const merged = mergeLines([...all].reverse(), now);
  expect(merged).toHaveLength(84);
  expect(merged[24].text).toBe("内容更新");
  expect(merged.map((x) => x.id)).toEqual(all.map((x) => x.id));
});
