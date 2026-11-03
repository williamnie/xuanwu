import { describe, expect, test } from "bun:test";
import { imSteerText, mergeImBurstPrompt } from "./imMessageMerge.ts";

describe("IM burst presentation", () => {
  test("a steered follow-up may answer an earlier clarifying question instead of only amending the current request", () => {
    const text = imSteerText({ messageId: "m2", text: "xuanwu-d3 那个" });
    expect(text).toContain("may also answer a question you asked earlier");
    expect(text).toContain("do not let either request drop");
    expect(text).not.toContain("Treat it as part of the current request");
    expect(text.endsWith("\nxuanwu-d3 那个")).toBe(true);
  });

  test("a merged burst keeps every message in order and carries the same earlier-question hint", () => {
    const prompt = mergeImBurstPrompt([
      { messageId: "m1", text: "今天做了哪些 issue" },
      { messageId: "m2", text: "xuanwu-d3 那个" }
    ]);
    expect(prompt).toContain("may also answer a question you asked earlier");
    expect(prompt.indexOf("今天做了哪些 issue")).toBeLessThan(prompt.indexOf("xuanwu-d3 那个"));
    expect(prompt).toContain("[2/2, latest] message=m2");
    expect(mergeImBurstPrompt([{ messageId: "m1", text: "  只有一条  " }])).toBe("只有一条");
  });
});
