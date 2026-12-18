/**
 * 飞书（本人）授权：凭据全由 lark-cli 保管，玄武和插件都不读不存。
 * `bun auth.ts check`：lark-cli 已配置应用，且已以你本人身份登录、权限齐全（退出码 0）。
 * `bun auth.ts login`：没配应用就走 lark-cli 的建应用链接，再以你本人身份登录；链接由页面展示。
 * 不再配置机器人：飞书机器人是玄武的原生 channel。
 */
import { lark } from "./lark.ts";
import { LARK, LARK_ENV, USER_SCOPES } from "./map.ts";

const scopes = `--scope=${USER_SCOPES.join(" ")}`;

async function interactive(args: string[]): Promise<number> {
  const proc = Bun.spawn([LARK, ...args], { stdin: "ignore", stdout: "inherit", stderr: "inherit", env: { ...process.env, ...LARK_ENV } });
  return proc.exited;
}

const mode = process.argv[2];
if (mode !== "check" && mode !== "login") {
  process.stderr.write("用法：bun auth.ts check|login\n");
  process.exit(2);
}

if (!Bun.which(LARK)) {
  console.error("还没装 lark-cli");
  process.exit(1);
}

if (mode === "login") {
  if ((await lark(["config", "show"])).code !== 0) {
    console.log("先建一个飞书应用：打开下面的链接按提示完成，完成后这里会自动继续。");
    const code = await interactive(["config", "init", "--new"]);
    if (code !== 0) process.exit(code);
  }
  console.log("以你本人身份登录飞书：打开下面的链接授权（读你的单聊、@你 的群消息，以你名义发消息）。");
  const code = await interactive(["auth", "login", scopes]);
  if (code !== 0) process.exit(code);
}

if ((await lark(["config", "show"])).code !== 0) {
  console.error("lark-cli 还没配置飞书应用：点「授权」");
  process.exit(1);
}
const check = await lark(["auth", "check", scopes]);
if (check.code !== 0) {
  console.error(`还没以你本人身份登录，或缺权限：点「授权」 ${(check.stdout || check.stderr).trim().slice(0, 300)}`);
  process.exit(1);
}
console.log("lark-cli 已配置，已以你本人身份登录。");
