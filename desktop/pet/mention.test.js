import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/** 考题：桌宠输入框里打 @。题面和网页、手机共用一份。跑法：bun test desktop/pet */
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const { mentionAt, pickAgents } = new Function(`${read("web/mention.js")}\nreturn { mentionAt, pickAgents };`)();
const { agents } = JSON.parse(read("../../mobile/contract/fixtures/agent_list.json"));
const { shows, puts } = JSON.parse(read("../../mobile/contract/fixtures/mention_cases.json"));

test("什么时候弹、弹哪几个", () => {
  for (const { text, caret, ids } of shows) {
    const at = mentionAt(text, caret);
    expect([text, at ? pickAgents(agents, at.word).map((one) => one.id) : []]).toEqual([text, ids]);
  }
});

test("选中以后换掉正在打的那一截，光标停在后面", () => {
  for (const { text, caret, id, after, at } of puts) expect(mentionAt(text, caret).put(id)).toEqual({ text: after, caret: at });
});
