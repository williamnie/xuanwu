import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("Linux 服务重装时留着局域网地址和上线核对的登记，这次带了新的就用新的", t => {
  const dir = mkdtempSync(join(tmpdir(), "core-env-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const unit = join(dir, "x.service");
  const lines = ['Environment="XUANWU_LAN_IP=192.168.1.20"', 'Environment="XUANWU_RELEASE_VERIFIERS={\\"a\\":1}"'];
  writeFileSync(unit, `[Service]\nEnvironment="PATH=/bin"\n${lines.join("\n")}\nRestart=on-failure\n`);
  const kept = env => execFileSync("bash", ["-euc", `MAC=; ${script.match(/^xml\(\).*$/m)[0]}
    ${script.match(/^service_env\(\) \{[^]*?^\}/m)[0]}
    service_env "$1"`, "test", unit], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(kept({}), lines);
  assert.deepEqual(kept({ XUANWU_LAN_IP: "10.0.0.8", XUANWU_RELEASE_VERIFIERS: '{"b":"50%"}' }),
    ['Environment="XUANWU_LAN_IP=10.0.0.8"', 'Environment="XUANWU_RELEASE_VERIFIERS={\\"b\\":\\"50%%\\"}"']);
  assert.deepEqual(kept({ XUANWU_LAN_IP: "" }), [lines[1]]);
  // 两种系统的服务文件都写这几项。
  assert.equal(script.match(/service_env "\$/g).length, 2);
});
