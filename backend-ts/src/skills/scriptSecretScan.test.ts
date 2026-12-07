import { expect, test } from "bun:test";
import { scriptLineHasSecret, scriptSecretLine } from "./scriptSecretScan.ts";

test("code that reads secrets from variables, responses or the environment is not a secret", () => {
  for (const line of [
    'file_token = data.get("fileToken", "")',
    'api_key = os.environ["DINGTALK_API_KEY"]',
    "TOKEN=$(cat ~/.xuanwu/hub_auth_token)",
    'headers = {"Authorization": f"Bearer {token}"}',
    'Authorization: "Bearer " + accessToken',
    'const accessToken = await getToken();',
    'password = input("password: ")',
    'SECRET_KEY = settings.secret_key',
    'token = ""',
    'API_KEY = "<your-api-key>"',
    'export TOKEN="${XUANWU_TOKEN}"',
    'ACCESS_TOKEN_URL = "https://api.dingtalk.com/v1.0/oauth2/accessToken"',
    'TOKEN_FIELD = "access_token"',
    'token_type = "Bearer"',
    'Before running CLI commands, set the bearer token when auth-protected.',
    '"colorToken": "common_level2_base_color"',
    '"sizeToken": "common_h4_text_style__font_size"'
  ]) expect(scriptLineHasSecret(line)).toBe(false);
});

test("hard-coded values are still secrets", () => {
  for (const line of [
    'API_KEY = "sk-live-0123456789abcdef0123456789abcdef"',
    'export API_KEY=9f8e7d6c5b4a39281706f5e4d3c2b1a0',
    'app_secret = "Zx9QwErTy42uIoP"',
    'curl -H "Authorization: Bearer 8f2b1c9d7e6a5f4b3c2d1e0f9a8b7c6d"',
    'key = "-----BEGIN RSA PRIVATE KEY-----"',
    'gh = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"',
    'jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlMTIzNDU2"'
  ]) expect(scriptLineHasSecret(line)).toBe(true);
  expect(scriptSecretLine("print('ok')\nAPI_KEY = \"sk-live-0123456789abcdef0123\"\n")).toBe("第 2 行疑似含有秘密");
});
