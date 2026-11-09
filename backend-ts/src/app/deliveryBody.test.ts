import { expect, test } from "bun:test";
import { deliveryBody } from "./feedProjection.ts";

test("delivery body drops the audit boilerplate and keeps the acceptance note", () => {
  expect(deliveryBody("本凭证关联执行事实，仅记录本地产物，不声明推送、PR、部署或发布结果。\nPI 已接受任务「加限制」。验收说明：首页最多选 12 项；未运行测试。"))
    .toBe("首页最多选 12 项；未运行测试。");
  expect(deliveryBody("已合并到 main")).toBe("已合并到 main");
});
