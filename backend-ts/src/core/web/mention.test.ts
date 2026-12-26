import { expect, test } from "bun:test";
import { type Mentions, mentionAt, optionsOf, pick } from "./mention.ts";

/** 考题：输入框里打 @，点名派给谁、说的是哪个项目。 */
const all = optionsOf({ agents: [{ id: "codex", name: "Codex", problem: null }, { id: "claude", name: "Claude", problem: null }, { id: "agy", name: "Antigravity", problem: "没登录" }], projects: [{ id: "moka", aliases: ["记账"], note: "默认 linux" }] });
const names = (text: string, caret = text.length) => { const at = mentionAt(text, caret); return at ? pick(all, at.word).map(one => one.id) : null; };

test("打 @ 出全部，AI 在前项目在后；接着打就筛；编号、名字、别名都认，不分大小写", () => {
  expect(names("@")).toEqual(["codex", "claude", "agy", "moka"]);
  expect(names("@c")).toEqual(["codex", "claude"]);
  expect(names("@AN")).toEqual(["agy"]);
  expect(names("让@记")).toEqual(["moka"]);
  expect(names("先说一句 @cl 后面还有", 8)).toEqual(["claude"]);
});

test("看得出哪个是项目、在哪；AI 只有名字，用不了的变灰、不写原因", () => {
  expect(all.map(one => [one.name, one.project, one.note])).toEqual([["Codex", false, ""], ["Claude", false, ""], ["Antigravity", false, ""], ["moka", true, "项目，默认 linux"]]);
  expect(all.filter(one => one.off).map(one => one.id)).toEqual(["agy"]);
  expect(optionsOf({ agents: [] })).toEqual([]); // 老玄武没有项目这一栏
});

test("邮箱、已经选完的、对不上的都不弹", () => {
  expect(names("发给 someone@c")).toBeNull();
  expect(names("@codex 修一下")).toBeNull();
  expect(names("没有")).toBeNull();
  expect(names("@小王")).toEqual([]);
});

const shared = async (name: string) => await Bun.file(new URL(`../../../../mobile/contract/fixtures/${name}.json`, import.meta.url)).json();
test("网页、手机、桌宠用同一份题面", async () => {
  const options = optionsOf(await shared("agent_list") as Mentions);
  const { shows, puts } = await shared("mention_cases");
  for (const { text, caret, ids } of shows) {
    const at = mentionAt(text, caret);
    expect([text, at ? pick(options, at.word).map(one => one.id) : []]).toEqual([text, ids]);
  }
  for (const { text, caret, id, after, at } of puts) expect(mentionAt(text, caret)!.put(id)).toEqual({ text: after, caret: at });
});
