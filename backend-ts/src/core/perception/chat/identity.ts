import { execFile } from "node:child_process";
import { identityOfStatus } from "../../../../plugins/dingtalk/watchAccount.ts";
import { LARK, LARK_ENV, selfOpenIdFromStatus } from "../../../../plugins/feishu-user/map.ts";
import { hostBaseEnv } from "../../../integrations/sourcePlugins/pluginEnv.ts";

// 监听进程仍连着旧账号时，发信命令使用的默认登录可能已经切换。沿用插件的身份解析和环境白名单。
export async function currentLogin(plugin: string, expected: string | undefined) {
  if (plugin !== "dingtalk" && plugin !== "feishu-user") return false;
  const ding = plugin === "dingtalk";
  return new Promise<boolean>(done => {
    execFile(ding ? "dws" : LARK, ["auth", "status", ...(ding ? ["--readonly","--format","json"] : ["--json"])], {
      env: { ...hostBaseEnv(), ...(ding ? {} : LARK_ENV) }, timeout: 5000, maxBuffer: 512 * 1024, encoding: "utf8",
    }, (error, output) => {
      if (error) return done(false);
      try {
        // 老版本仅报告登录成功。出现组织标识或账号状态不确定时，不沿用无账号的旧会话。
        if (!expected) {
          const row = JSON.parse(output);
          return done(ding && row?.authenticated === true && !row.reason && !row.corp_id && !row.user_id);
        }
        done((ding ? identityOfStatus(output) : selfOpenIdFromStatus(output)) === expected);
      }
      catch { done(false); }
    });
  });
}
