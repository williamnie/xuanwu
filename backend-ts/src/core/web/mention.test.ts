import { expect, test } from "bun:test";
import { mentionAt, pick } from "./mention.ts";

/** 考题：输入框里打 @，点名派给谁。 */
const all = [{ id: "codex", name: "Codex" }, { id: "claude", name: "Claude" }, { id: "agy", name: "Antigravity" }, { id: "hermes", name: "Hermes" }];
const names = (text: string, caret = text.length) => { const at = mentionAt(text, caret); return at ? pick(all, at.word).map(one => one.id) : null; };

test("打 @ 出全部，接着打就筛；编号和名字都认，不分大小写", () => {
  expect(names("@")).toEqual(["codex", "claude", "agy", "hermes"]);
  expect(names("@c")).toEqual(["codex", "claude"]);
  expect(names("@AN")).toEqual(["agy"]);
  expect(names("让@her")).toEqual(["hermes"]);
  expect(names("先说一句 @cl 后面还有", 8)).toEqual(["claude"]);
});

test("邮箱、已经选完的、对不上的都不弹", () => {
  expect(names("发给 someone@c")).toBeNull();
  expect(names("@codex 修一下")).toBeNull();
  expect(names("没有")).toBeNull();
  expect(names("@小王")).toEqual([]);
});

test("选中以后换掉正在打的那一截，光标停在后面", () => {
  const at = mentionAt("让 @cl修一下", 5)!;
  expect(at.put("claude")).toEqual({ text: "让 @claude 修一下", caret: 10 });
  expect(mentionAt("@co", 3)!.put("codex")).toEqual({ text: "@codex ", caret: 7 });
});
