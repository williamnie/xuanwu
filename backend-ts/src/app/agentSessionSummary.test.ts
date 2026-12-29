import { expect, test } from "bun:test";
import { withoutMemoryCitation, displayTitleLine, agentSessionHeadline, isInjectedAgentPrompt, summarizeAgentReply, agentReplyAsksUser, agentReplyNeedsInput } from "./agentSessionSummary.ts";

test("session headline uses latest prompt first nonempty line, then title and agent/project fallback", () => {
  expect(agentSessionHeadline("  \n  把   滑动修好 \n后面是说明", "旧标题", "codex", "xuanwu")).toBe("把 滑动修好");
  expect(agentSessionHeadline(" \n", " 会话标题\n其它", "claude", "xuanwu")).toBe("会话标题");
  expect(agentSessionHeadline("", "", "codex", "xuanwu")).toBe("codex 在 xuanwu 跑完了");
  expect(agentSessionHeadline("", "", "claude", "")).toBe("claude 跑完了");
  const title = agentSessionHeadline("😀".repeat(60), "", "codex", "");
  expect(Array.from(title)).toHaveLength(40);
  expect(title.endsWith("…")).toBe(true);
});

for (const [input, output] of [
  ["# 修改\n\n改了两处。\n\n**结论**：[全部通过](https://example.test/results)，可以 review。", "结论：全部通过，可以 review。"],
  ["## Result\n\nImplementation details.\n\n- **All tests pass**; see [results](https://example.test).", "All tests pass; see results."],
  ["说明。\n\n```ts\nconst secret = 'not a summary';\n```\n\n最终已修好。", "最终已修好。"],
  ["Done.\n\n| Check | Result |\n| --- | --- |\n| unit | pass |", "Done."],
  ["Done.\n\nCheck | Result\n--- | ---\nunit | pass", "Done."],
  ["```dart\nprint('done?');\n```", ""],
  ["~~~sh\necho done\n~~~", ""],
  ["```js\nunclosed code", ""],
  ["\n \n", ""],
  ["> 最终结论：`flutter test` 已通过。", "最终结论：flutter test 已通过。"],
  ["- [x] completed\n- no failures", "completed no failures"],
  ["First.\n\nSee [report][result].\n\n[result]: https://example.test/report", "See report."],
]) test(`plain final paragraph: ${JSON.stringify(input)}`, () => {
  expect(summarizeAgentReply(input!)).toBe(output!);
});

test("long conclusions clip at 120 Unicode characters without splitting emoji", () => {
  const summary = summarizeAgentReply("Details.\n\n" + "修😀".repeat(100));
  expect(Array.from(summary)).toHaveLength(120);
  expect(summary.endsWith("…")).toBe(true);
});

test("headlines redact credentials and absolute paths before truncation", () => {
  const secret="sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  const title=agentSessionHeadline(`检查 token is ${secret}`,"","codex","");
  expect(title).toContain("[redacted]");
  expect(title).not.toContain(secret);
  expect(agentSessionHeadline(title,"","codex","")).toBe(title);
  expect(agentSessionHeadline("修复 /workspace/private/xuanwu 的问题","","codex","")).toBe("修复 [redacted-path] 的问题");
  expect(agentSessionHeadline("修复 C:\\private\\xuanwu 的问题","","codex","")).toBe("修复 [redacted-path] 的问题");
});

for (const input of ["需要我继续吗？", "Shall I continue?", "Done.\n\nWould you like me to deploy?", "是否需要我继续部署", "要不要我先补测试", "接下来，可以吗", "请确认是否继续", "可以部署，请确认。", "Details.\n\n" + "你".repeat(150) + "是否继续？"])
  test(`direct question: ${input.slice(0, 50)}`, () => { expect(agentReplyAsksUser(input)).toBe(true); });

for (const input of ["已确认所有测试通过。", "是否成功已经确认。", "没有需要确认的事项。", "如果要确认，请在电脑上查看日志。", "Tests confirm whether the path is valid.", "示例：要不要继续？", "用户问：是否可以部署？", "Example: should we proceed?", "“是否继续？”", "```ts\nconst question = 'continue?';\n```", "说明？\n\n全部完成。", ""])
  test(`not a direct question: ${input}`, () => { expect(agentReplyAsksUser(input)).toBe(false); });

for (const reply of [
  "已修好，测试通过。要不要我顺便提交？",
  "已完成，**需要我再补一份说明吗？**",
  "修复已完成。\n\n接下来，要不要我帮你部署",
  "已完成，接下来要不要我再补测试？",
  "已验证。你需要我帮忙写说明吗？",
  "Done.\n\nWould you like me to deploy?",
  "Done. Shall I continue?",
  "All tests pass. Want me to also update the docs?",
  "Fixed. Should I also add a regression test?",
  "已做完。是否需要顺便把文档也更新一下？",
  "Done. Should I commit this too?",
  "示例：请提供版本号后才能继续。",
  "已完成。", "示例：选哪一种？",
]) test(`结果和可选后续不要求处理：${reply}`, () => { expect(agentReplyNeedsInput(reply)).toBe(false); });

for (const reply of [
  "两种蓝都行，你要深的还是浅的？",
  "需要我们提供哪种格式？",
  "已完成解析。导出格式还没定，选 CSV 还是 Excel？",
  "需要你确认才能继续。\n\n要不要我现在部署？",
  "备份已完成。请确认是否允许删除旧数据。",
  "要不要我用测试环境，还是直接上线？",
  "Which account should I use?",
  "I need your approval before I can continue.\n\nWould you like me to deploy?",
  "还缺目标分支，需要你确认后才能继续。",
  "I need your approval before I can proceed.",
]) test(`阻塞、授权和选择仍需处理：${reply}`, () => { expect(agentReplyNeedsInput(reply)).toBe(true); });


test("headline skips injected envelopes as a whole and falls back through recent human prompts and title", () => {
  for (const prompt of ["[ocs wake] agent mentioned you", "  \n[Cross-session idle notice]", "‹cross-session-message sender=agent›", "<cross-session-message sender=agent>", "[来自 Claude：review]", "[来自本机 Claude：任务]"]) {
    expect(isInjectedAgentPrompt(prompt)).toBe(true);
    expect(agentSessionHeadline([`${prompt}\n不要把这行当人类标题`, "", "  继续修复滑动\n具体说明"], "原始标题", "codex", "xuanwu")).toBe("继续修复滑动");
    expect(agentSessionHeadline(prompt, "会话原始标题", "codex", "xuanwu")).toBe("会话原始标题");
  }
  for (const prompt of ["我想了解 [ocs wake] 的含义", "Cross-session 的界面设计", "修复英文 prompt", "普通中文问题"]) expect(isInjectedAgentPrompt(prompt)).toBe(false);
  expect(agentSessionHeadline(["[ocs wake] tool", "[来自 Claude]"], "[Cross-session message]", "claude", "")).toBe("claude 跑完了");
});

test("display titles recover the request behind an IDE preamble and sanitize paths", () => {
  expect(displayTitleLine("# Files mentioned by the user:\n/a/b.txt\n# My request for Codex:\n检查 /private/project 的布局")).toBe("检查 [redacted-path] 的布局");
  expect(displayTitleLine("# Files mentioned by the user:")).toBe("");
  expect(displayTitleLine("# My request for Codex:\n[ocs wake] bot")).toBe("");
  expect(displayTitleLine("[ocs wake] bot\n# My request for Codex:\nInjected")).toBe("");
});

test("Codex 附件说明和图片标签不当作任务标题", () => {
  const files = "# Files mentioned by the user:\n\n## codex-clipboard-example.png: /tmp/example.png\nImage attachment: true";
  expect(displayTitleLine(files + "\n\n## My request:\n缩小视频切换动画\n下一行")).toBe("缩小视频切换动画");
  expect(displayTitleLine(files + "\n\n## My request:\n<image name=\"Image #1\">")).toBe("");
  expect(displayTitleLine(files.replaceAll("\n", " "))).toBe("");
  expect(displayTitleLine("## My request:\n[ocs wake] bot")).toBe("");
});

test("Codex 记忆引用不充当结论，也不遮住需要主人回答的问题", () => {
  const id = "11111111-aaaa-4aaa-8aaa-111111111111";
  const citation = "\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[demo]\n</citation_entries>\n<rollout_ids>\n" + id + "\n</rollout_ids>\n</oai-mem-citation>";
  expect(summarizeAgentReply("已修复。\n\n**测试通过**，尚未部署。" + citation)).toBe("测试通过，尚未部署。");
  expect(summarizeAgentReply(citation)).toBe("");
  expect(summarizeAgentReply("已完成。" + citation.slice(0, -30))).toBe("已完成。");
  expect(agentReplyAsksUser("需要继续部署吗？" + citation)).toBe(true);
  expect(summarizeAgentReply("已生成订单 " + id)).toBe("已生成订单 " + id);
  expect(summarizeAgentReply("示例：\n\n~~~xml" + citation + "\n~~~\n\n已修复显示问题。" + citation)).toBe("已修复显示问题。");
});

test("记忆引用紧接最后一句时，保留摘要、问题和正文里的标签示例", () => {
  const id = "018e1000-aaaa-7000-8000-111111111111";
  const citation = `<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[demo]\n</citation_entries>\n<rollout_ids>\n${id}\n</rollout_ids>\n</oai-mem-citation>`;
  for (const gap of ["", " ", "\r\n"]) {
    expect(summarizeAgentReply("已更新。\n\n**原有配置已保留。**" + gap + citation)).toBe("原有配置已保留。");
    expect(agentReplyAsksUser("现在重启吗？" + gap + citation)).toBe(true);
    expect(summarizeAgentReply("已完成。" + gap + citation.slice(0, -30))).toBe("已完成。");
  }
  for (const text of ["示例 <oai-mem-citation>正文</oai-mem-citation>", "解释 <oai-mem-citation> 标签", "这是样例" + citation + "，请勿修改。", "订单号 " + id]) {
    expect(withoutMemoryCitation(text)).toBe(text);
  }
});
