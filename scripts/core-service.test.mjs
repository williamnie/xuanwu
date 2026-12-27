import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = readFileSync(new URL("./core-service.sh", import.meta.url), "utf8");

// 不写的话，macOS 会限制后台服务读盘。磁盘一忙，启动要几分钟，网页一阵一阵没反应。
test("Mac 上装的服务写明不限速", () => {
  assert.match(script, /<key>ProcessType<\/key><string>Interactive<\/string>/);
});

test("装玄武本体不要求先登录 Codex", () => {
  assert.doesNotMatch(script, /auth\.json|codex login/i);
});

test("中枢归档带上网页共用的 Markdown 渲染器和本地解析库", t => {
  const dir = mkdtempSync(join(tmpdir(), "core-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 只运行取代码这一步，跳过依赖安装和服务操作。
  const copy = script.match(/^copy_code\(\) \{[^]*?^\}/m)[0];
  execFileSync("bash", ["-ec", `set -o pipefail
    ROOT="$PWD"
    APP="$1/app"
    say() { :; }
    ${copy}
    copy_code true`, "test", dir], { cwd: new URL("../", import.meta.url) });
  for (const name of ["markdown.js", "vendor/marked.umd.js", "vendor/marked.LICENSE"]) {
    const path = "desktop/pet/web/" + name;
    assert.deepEqual(readFileSync(join(dir, "app.new", path)), readFileSync(new URL("../" + path, import.meta.url)));
  }
});
