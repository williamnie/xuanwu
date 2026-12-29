import { expect, test } from "bun:test";
import { LAST_LINE, reported, trimmed } from "./codeReport.ts";

/** 考题：代码 AI 最后怎么写都认得出提交号，认不出的不乱猜。 */
const A = "3f0c9a1", B = "b72d4e8", LONG = "0123456789abcdef0123456789abcdef01234567";

test("交代它写的那一行，各种写法都认得出", () => {
  expect(LAST_LINE).toContain("提交：");
  for (const said of [
    `改好了。\n提交：${A}、${B}`, `改好了。\n\n**提交：** \`${A}\` \`${B}\``, `- 提交: ${A} 写明单位；${B} 补测试`, `提交：${A.toUpperCase()}，${B}\n\n有别的问题再叫我`,
    `改好了。\n提交：\n- ${A} 写明单位\n- ${B} 补测试`, `### 提交：\n\n1. \`${A}\` 写明单位\n2. \`${B}\` 补测试\n\n上线的事没做，参照 ${LONG}`,
  ]) expect(reported(said), said).toEqual({ ids: [A, B], claimed: true });
  expect(reported(`好了\n提交：${LONG}`)).toEqual({ ids: [LONG], claimed: true });
});

test("没提交的，把它说的原因带回来；一半提交了一半没有，两样都要", () => {
  expect(reported("改好了\n没提交：提交前的检查被 draft.js 拦住")).toEqual({ ids: [], claimed: false, none: "提交前的检查被 draft.js 拦住" });
  expect(reported("看过了\n提交：没有，不用改")).toEqual({ ids: [], claimed: false, none: "没有，不用改" });
  expect(reported("改好了\n没提交：\n- a.ts 里混着别人的改动")).toMatchObject({ none: "a.ts 里混着别人的改动" });
  expect(reported("改好了\n没提交：")).toMatchObject({ none: "没说原因" });
  expect(reported(`提交：${A}\n没提交：b.ts 分不开`)).toEqual({ ids: [A], claimed: true, none: "b.ts 分不开" });
});

test("没照写的，从话里找到的号不算它报的；一个都没有就空着", () => {
  expect(reported(`已经提交到 main（${A}），测试都过了`)).toEqual({ ids: [A], claimed: false });
  expect(reported("改好了，测试都过了")).toEqual({ ids: [], claimed: false });
});

test("太长只掐中间，开头和最后一行都留着", () => {
  const got = trimmed(`改了导出。${"细节".repeat(4000)}\n提交：${A}`);
  expect(got.length).toBeLessThanOrEqual(4000);
  expect(got).toStartWith("改了导出。");
  expect(reported(got)).toEqual({ ids: [A], claimed: true });
});
