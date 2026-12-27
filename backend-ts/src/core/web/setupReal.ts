import { join } from "node:path";
import { checkInstalledCli, cliInstallPlan } from "../../integrations/sourcePlugins/pluginCliInstall.ts";
import { loadPluginDir, officialPluginsDir } from "../../integrations/sourcePlugins/pluginCatalog.ts";
import { LocalPluginHost } from "../../integrations/sourcePlugins/localPluginHost.ts";
import { hostBaseEnv, runPluginCommand, settingsEnv } from "../../integrations/sourcePlugins/pluginEnv.ts";
import { JsonlSplitter, TailBuffer } from "../../integrations/sourcePlugins/pluginLines.ts";
import { PluginLoginSessions } from "../../integrations/sourcePlugins/pluginLogin.ts";
import { type ToolInstallPlan, ToolInstaller } from "../../integrations/toolInstall/toolInstaller.ts";
import { validateSourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { HERDR_INSTALL_SCRIPT } from "../../providers/claude/herdrInstall.ts";
import { herdrVersion, herdrVersionSupported } from "../../providers/claude/herdrVersion.ts";
import { whichOnPath } from "../../util/userBin.ts";
import type { AccountId, SetupDeps, ToolId } from "./setup.ts";

/** 来源都写死在这里和插件清单里，网页传不进别的包名和网址。 */
const PLANS: Partial<Record<ToolId, ToolInstallPlan>> = {
  codex: { method: "npm", package: "@openai/codex" },
  claude: { method: "npm", package: "@anthropic-ai/claude-code" },
  herdr: { method: "script", url: HERDR_INSTALL_SCRIPT },
};
function pluginOf(id: AccountId) {
  const plugin = loadPluginDir(join(officialPluginsDir(), id), "catalog");
  if ("reason" in plugin) throw new Error(`插件 ${id} 读不出来：${plugin.reason}`);
  return plugin;
}
const BEHIND: Partial<Record<ToolId, AccountId>> = { dws: "dingtalk", "lark-cli": "feishu-user" };
const LOOK = 500;

export function realSetup(own: Pick<SetupDeps, "changed" | "refresh" | "self">): SetupDeps {
  const installer = new ToolInstaller(), logins = new PluginLoginSessions(), host = new LocalPluginHost();
  async function check(id: ToolId) {
    const from = BEHIND[id];
    if (!whichOnPath(id)) return { version: "", reason: "missing" };
    if (from) { const plugin = pluginOf(from); return await checkInstalledCli(plugin, plugin.manifest.requires!.find(one => one.bin === id)!); }
    const child = Bun.spawn([whichOnPath(id)!, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 });
    const text = await new Response(child.stdout).text(), code = await child.exited;
    if (code !== 0) return { version: "", reason: "装了，但跑不起来" };
    const version = id === "herdr" ? herdrVersion(text) : /\d+\.\d+\.\d+/.exec(text)?.[0] ?? "";
    return { version, reason: id === "herdr" && !herdrVersionSupported(version) ? "太旧了，要 0.9.5 以上，点安装就会更新" : "" };
  }
  /** 老的那几个只能问，不会说。隔一会儿看一眼有没有新的。 */
  async function follow<T extends { state: string; output: string }>(get: () => T | null, say: (text: string) => void): Promise<T | null> {
    for (let told = "";;) {
      const now = get();
      if (now && now.output !== told) { say(now.output.startsWith(told) ? now.output.slice(told.length).trim() : now.output.trim()); told = now.output; }
      if (!now || now.state !== "running") return now;
      await Bun.sleep(LOOK);
    }
  }
  return {
    ...own, check, npm: () => !!whichOnPath("npm"),
    async install(id, say) {
      const from = BEHIND[id], plan = from ? cliInstallPlan(pluginOf(from).manifest.requires!.find(one => one.bin === id)!) : PLANS[id];
      if (!plan) return "没有登记怎么装它";
      installer.start({ bin: id, plan, verify: async () => { const got = await check(id); return { ...got, reason: got.reason === "missing" ? "装完了，但还是找不到它" : got.reason }; } });
      const over = await follow(() => installer.get(id), say);
      return over?.state === "succeeded" ? "" : "没装成，上面是它说的";
    },
    async signedIn(id) {
      const plugin = pluginOf(id);
      return (await runPluginCommand(plugin, plugin.manifest.auth!.check!, { timeoutMs: 30_000 })).status === 0;
    },
    login(id, say) {
      const done = (async () => {
        await logins.start(id, pluginOf(id));
        const over = await follow(() => logins.get(id), say);
        return over?.state === "succeeded" ? "" : "没登录上，再试一次";
      })();
      return { done, stop: () => logins.cancel(id) };
    },
    listen(on) {
      const plugin = pluginOf("dingtalk"), { source, settings } = plugin.manifest, tail = new TailBuffer(2048);
      const lines = new JsonlSplitter({ oversize: () => {}, line: text => {
        let row: unknown;
        try { row = JSON.parse(text); } catch { return; }
        const checked = validateSourceEventLine(row);
        if (checked.ok) on(checked.event);
      } });
      const child = host.launch({ cwd: plugin.dir, command: source.command, keepStdinOpen: true, onStdout: chunk => lines.push(chunk), onStderr: chunk => tail.push(chunk),
        env: { ...hostBaseEnv(), ...settingsEnv(settings ?? [], {}), XUANWU_CURSOR: "", XUANWU_SOURCE: "dingtalk", DWS_SELF_ID: "" } });
      return {
        gone: child.exited.then(exit => `收消息的断了：${exit.error ?? (tail.text().trim().split("\n").at(-1) || `退出码 ${exit.code}`)}`),
        stop: async () => { await child.stop(source.stop_grace_ms ?? 20_000); },
      };
    },
  };
}
