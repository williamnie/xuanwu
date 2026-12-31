import { expect, test } from "bun:test";
import { redactionRegistry } from "../security/redactionRegistry.ts";
import { toolArgs, toolText } from "./toolPrivacy.ts";

const secret = "PRIVATE_DUMMY_8503";
function check(text: string, name = "run_command") {
  const safe = toolText(name, text);
  expect(safe).not.toContain(secret);
  expect(toolText(name, safe)).toBe(safe);
  return safe;
}

test("记录保留 JSON 结构、换行和普通业务字段，不改变交给工具的参数", () => {
  const original = { issues: [40, 41, 43], to: "done", note: "主人确认已完成", count: 0, ok: false,
    nested: [null, { input_tokens: 170, output_tokens: 12, token_count: 182, code: 128, url: "https://example.test" }] };
  const text = JSON.stringify(original, null, 2);
  expect(toolArgs("move_issue", original)).toEqual(original);
  expect(toolText("move_issue", text)).toBe(text);
  const normal = "结果为 0\n" + "测试结果".repeat(20_000) + "\n耗时 28ms\n";
  expect(toolText("run_command", normal)).toBe(normal);
});

test("嵌套凭据和任意请求头、环境变量先脱敏，旧的 JSON 返回再次脱敏也能解析", () => {
  const input = { items: [{ title: "测试", apiKey: secret, refresh_token: secret, password: secret, Cookie: secret,
    Headers: { custom: secret }, env: { RAW: secret }, 验证码: secret, secret: [secret], note: '{"authToken":"' + secret + '"}' }] };
  const args = toolArgs("mcp__example__read", input);
  expect(JSON.stringify(args)).not.toContain(secret);
  expect(toolArgs("mcp__example__read", args)).toEqual(args);
  expect(input.items[0].password).toBe(secret);
  const result = JSON.parse(check(JSON.stringify(input), "mcp__example__read"));
  expect(result.items[0].title).toBe("测试");
  expect(result).toEqual(args);
  const mixed = check('{"ok":true,"access_token":"' + secret + '"}\n\n【跑完了】');
  expect(mixed).toContain("【跑完了】");
});

test("隐藏命令参数、认证头、URL、中文验证码和多行私钥，不漏截断前的敏感串", () => {
  for (const command of [
    'curl --token=' + secret + ' -s https://example.test',
    "tool --password 'two words " + secret + "' --token " + secret,
    'curl -H "X-Example: ' + secret + '" -u "alice:' + secret + '" /',
    "curl --header='Authorization: Basic " + secret + "' -b 'session=" + secret + "' /",
    "MY_API_KEY='" + secret + "' yarn test",
    "curl https://user:" + secret + "@example.test/a?key=" + secret + "&page=2",
    "登录验证码为 674103，认证码：" + secret,
    "Cookie: sid=" + secret + "; other=" + secret,
    "-----BEGIN PRIVATE KEY-----\n" + secret + "\n-----END PRIVATE KEY-----",
  ]) {
    const safe = check(command);
    expect(safe).not.toContain("674103");
    expect(JSON.stringify(toolArgs("run_command", { command }))).not.toContain(secret);
  }
  redactionRegistry.register(secret);
  try { check("无标签的值 " + secret); } finally { redactionRegistry.unregister(secret); }
});

test("MCP 接入参数及结果整体省略，工具图片不落 base64 正文，不能借原型键改变对象", () => {
  const opaque = { args: ["start", secret], url: "https://example.test/" + secret };
  expect(JSON.stringify(toolArgs("mcp_add", opaque))).not.toContain(secret);
  check("服务返回 " + secret, "mcp_add");
  const image = { type: "image", mimeType: "image/png", data: "YWJj".repeat(300) };
  const payload = JSON.parse('{"__proto__":{"password":"' + secret + '"},"ok":true}');
  const result = toolArgs("read_file", { image, payload, inline: "data:image/png;base64," + image.data });
  expect(JSON.stringify(result)).not.toContain(image.data);
  expect(JSON.stringify(result)).not.toContain(secret);
  expect(result).toMatchObject({ image: { mimeType: "image/png" }, payload: { ok: true } });
  expect(toolText("read_file", JSON.stringify(image))).not.toContain(image.data);
  for (const payload of [{ source: { type: "base64", media_type: "image/png", data: image.data } },
    { image_base64: image.data }, { mediaType: "image/png", bytes: image.data }]) {
    expect(toolText("read_file", JSON.stringify(payload))).not.toContain(image.data);
  }
  check('{"token":"' + secret + '","token":"[redacted]"}');
});
