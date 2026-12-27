/**
 * 钉钉授权检测：`bun auth.ts check`，已登录退出码 0。
 * `dws auth status` 没登录时退出码也是 0，只在 JSON 里写 `authenticated: false`，所以要看内容。
 * 只有明确说没登录才算未授权：access token 过期但还能续期时 dws 仍返回 true；
 * 带 `reason` 的是登录密钥读不到之类的不确定状态，不因此停掉正在运行的来源。
 */
import { dwsSignedOut } from "./map.ts";
import { identityOfStatus } from "./watchAccount.ts";

if (process.argv[2] !== "check") {
  process.stderr.write("用法：bun auth.ts check\n");
  process.exit(2);
}
if (!Bun.which("dws")) {
  process.stderr.write("还没装 dws\n");
  process.exit(1);
}
const proc = Bun.spawn(["dws", "auth", "status", "--readonly", "--format", "json"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
if (code !== 0) {
  process.stderr.write(stderr.trim() || stdout.trim() || `dws auth status 退出码 ${code}`);
  process.exit(1);
}
if (dwsSignedOut(stdout)) {
  process.stderr.write("dws 还没登录：点「授权」\n");
  process.exit(1);
}
const account = process.env.XUANWU_CORE_WATCH === "1" ? identityOfStatus(stdout) : undefined;
console.log(account ? JSON.stringify({ account }) : "dws 已登录。");
