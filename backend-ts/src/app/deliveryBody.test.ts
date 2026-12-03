import { expect, test } from "bun:test";
import { deliveryBody } from "./feedProjection.ts";

test("delivery body drops the audit boilerplate and keeps the acceptance note", () => {
  expect(deliveryBody("本凭证关联执行事实，仅记录本地产物，不声明推送、PR、部署或发布结果。\nPI 已接受任务「加限制」。验收说明：首页最多选 12 项；未运行测试。"))
    .toBe("首页最多选 12 项；未运行测试。");
  expect(deliveryBody("已合并到 main")).toBe("已合并到 main");
});

test("delivery body shows only the owner-facing result when acceptance wrote one", () => {
  expect(deliveryBody("本凭证关联执行事实，仅记录本地产物，不声明推送、PR、部署或发布结果。\nPI 已接受任务「排查回复」。结果：原因是完成回复没用执行者写好的正文，已修复；你不用做什么。\n验收说明：本任务要求排查……"))
    .toBe("原因是完成回复没用执行者写好的正文，已修复；你不用做什么。");
});

test("delivery result is also found in records written in English", () => {
  expect(deliveryBody('This proof links execution facts and only records local artifacts; it doesn\'t claim push, PR, deploy or release results.\nPI accepted the task "Fix "quoted" title". Result: Fixed, not deployed yet.\nAcceptance notes: checked the diff.'))
    .toBe("Fixed, not deployed yet.");
});
