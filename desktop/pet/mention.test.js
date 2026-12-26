import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/** 考题：桌宠输入框里打 @。题面和网页、手机共用一份。跑法：bun test desktop/pet */
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { mentionAt, mentionOptions, pickMentions } = new Function(`${read("web/mention.js")}\nreturn { mentionAt, mentionOptions, pickMentions };`)();
const options = mentionOptions(JSON.parse(read("../../mobile/contract/fixtures/agent_list.json")));
const { shows, puts } = JSON.parse(read("../../mobile/contract/fixtures/mention_cases.json"));

test("什么时候弹、弹哪几个", () => {
  for (const { text, caret, ids } of shows) {
    const at = mentionAt(text, caret);
    expect([text, at ? pickMentions(options, at.word).map((one) => one.id) : []]).toEqual([text, ids]);
  }
});

test("选中以后换掉正在打的那一截，光标停在后面", () => {
  for (const { text, caret, id, after, at } of puts) expect(mentionAt(text, caret).put(id)).toEqual({ text: after, caret: at });
});

test("AI 在前项目在后，看得出哪个是项目；老玄武没有项目这一栏也照常", () => {
  expect(options.at(-1)).toEqual({ id: "site.js", name: "site.js", also: [], project: true, off: false, note: "项目，本机" });
  expect(options.find((one) => one.id === "agy")).toMatchObject({ project: false, off: true, note: "现在用不了：要先在终端里开一次 agy 验证账号" });
  expect(mentionOptions({ agents: [{ id: "codex", name: "Codex", problem: null }] }).length).toBe(1);
  expect(mentionOptions({})).toEqual([]);
});
