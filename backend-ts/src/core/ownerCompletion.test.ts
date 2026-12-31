import { expect, test } from "bun:test";
import type { Turn } from "./turn.ts";
import { ownerCompletion } from "./ownerCompletion.ts";

function owner(body: string): Turn {
  return {
    id: 1, from: "owner", name: "主人", channel: "网页", startedAt: 1, followsUp: false, did: [], tools: 0,
    mails: [{ id: 1, who: "owner", name: "主人", channel: "网页", body, note: null, files: "[]",
      key: "web:1", said_at: 1, received_at: 1, todo: null, follows_up: 0, tries: 1 }],
  };
}

test("主人明确说做完或要求结单，只取原话点名的看板编号", () => {
  for (const [words, ids] of [
    ["40,41,43我都手动处理完成了，改成完成态吧", [40, 41, 43]],
    ["把 #43 标记为已完成", [43]],
    ["Issue #40、#41、#43 都是我自己做完了", [40, 41, 43]],
    ["我已经手动完成了 #43。", [43]],
    ["请帮我把任务 40 和 41 都改为完成状态。", [40, 41]],
    ["#43 我处理好了", [43]],
    ["Issue #40 已完成", [40]],
    ["I43、I43 算完成吧", [43]],
    ["#40、41 我处理好了", [40, 41]],
    ["任务 40、41 已完成", [40, 41]],
    ["40、41 标记为已完成", [40, 41]],
  ] as const) expect(ownerCompletion(owner(words)), words).toEqual([...ids]);
});

test("不能把疑问、转述、条件、否定或相邻数字当成结单指令", () => {
  for (const words of [
    // 玄武列过 1、2、3 的话，这些更可能是在回答那份清单，交给主脑看上下文。
    "1、3 完成了", "40、43 完成了", "3 已完成", "1和3我都做完了", "1、3 算完成吧", "1、#3 完成了",
    "完成了", "我完成了 3", "请把 #43 做完了", "把这三项改成完成吧", "明天把 #40 改成完成", "如果 #41 测过了，把 #41 标为完成",
    "#43 我还没处理完", "#43 已完成，别改状态", "把 #40 标记为已完成吗", "把 #43 标记为已完成？",
    "为什么 #43 不能改成已完成", "孟浩说 #43 已完成", "「#43 已完成」", "示例：把 #43 标记为已完成",
    "```\n#43 已完成\n```", "#40 已完成，#41 不要动", "#40、41 我处理好了，#43 取消",
    "#40 已完成\n把 #41 标记为已完成", "我准备处理 #43", "把 #43 处理完成", "合并 #43，完成后部署",
    "T43 已完成", "J108 已完成", "把 40-43 标记为已完成", "2026-12-30 #43 已完成", "#40 41 已完成",
    "订单 43 已完成", "#0 已完成", "#9007199254740992 已完成", Array.from({ length: 201 }, (_, i) => i + 1).join(",") + "我都完成了",
  ]) expect(ownerCompletion(owner(words)), words).toBeUndefined();
});

test("只认本轮主人的单条独立原话，不认结果、助手、按钮选项或被新话打断的回合", () => {
  const turn = owner("把 #43 标记为已完成"), [mail] = turn.mails;
  for (const change of [
    { from: "result", followsUp: true }, { from: "other" }, { mails: [{ ...mail, who: "ai" }] },
    { mails: [mail, mail] }, { mails: [] }, { job: "J1" }, { void: "作废" }, { hand: "网页" },
    { mails: [{ ...mail, note: "主人回答待办 T1 的这个问题：现在怎么办？", todo: 1 }] },
    { mails: [{ ...mail, files: '[{"id":"file-1"}]' }] },
  ] satisfies Partial<Turn>[]) expect(ownerCompletion({ ...turn, ...change })).toBeUndefined();
});
