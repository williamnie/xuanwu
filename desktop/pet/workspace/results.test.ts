import { expect, test } from "bun:test";
import { resultLink } from "./results.ts";

const done = { ref: "T42", title: "核对清单", result: "已核对", at: 1 };

test("最近完成按来源和编号打开，标题相同也能区分任务、待办和评审", () => {
  const task = resultLink({ ...done, ref: "#8", issue: 8 });
  const todo = resultLink(done);
  const review = resultLink({ ...done, ref: "J9", review: "abc/123" });
  expect([task.path, todo.path, review.path]).toEqual(["issues/8", "home/T42", "review/abc%2F123"]);
  expect([task.label, todo.label, review.label]).toEqual(["任务", "待办", "评审"]);
  expect(new Set([task.icon, todo.icon, review.icon]).size).toBe(3);
});

test("跟进、会话和接手有各自的结果页", () => {
  const follow = resultLink({ ...done, watch: true });
  const session = resultLink(done, { sessionTask: true });
  const takeover = resultLink(done, { sessionTask: true, takeover: true });
  expect([follow.path, session.path, takeover.path]).toEqual(["followup/42", "watch/42", "takeover/42"]);
  expect(new Set([follow.icon, session.icon, takeover.icon]).size).toBe(3);
});
