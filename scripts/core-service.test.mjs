import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const script = readFileSync(new URL("./core-service.sh", import.meta.url), "utf8");

// 不写的话，macOS 会限制后台服务读盘。磁盘一忙，启动要几分钟，网页一阵一阵没反应。
test("Mac 上装的服务写明不限速", () => {
  assert.match(script, /<key>ProcessType<\/key><string>Interactive<\/string>/);
});

test("装玄武本体不要求先登录 Codex", () => {
  assert.doesNotMatch(script, /auth\.json|codex login/i);
});
