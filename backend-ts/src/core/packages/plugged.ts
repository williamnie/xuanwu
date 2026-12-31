import { join, resolve } from "node:path";
import { USER_SCOPES } from "../../../plugins/feishu-user/map.ts";
import { watchProfile } from "../../../plugins/dingtalk/watchAccount.ts";
import { LocalPluginHost, type PluginProcess } from "../../integrations/sourcePlugins/localPluginHost.ts";
import { type ActionCommand, runOneShot, runSend, type SendOutcome } from "../../integrations/sourcePlugins/pluginActions.ts";
import { loadPluginDir, officialPluginsDir } from "../../integrations/sourcePlugins/pluginCatalog.ts";
import { type DirectoryResult, runDirectory } from "../../integrations/sourcePlugins/pluginDirectory.ts";
import { hostBaseEnv, missingRequirements, runPluginCommand, settingsEnv } from "../../integrations/sourcePlugins/pluginEnv.ts";
import { JsonlSplitter, TailBuffer } from "../../integrations/sourcePlugins/pluginLines.ts";
import { type MediaResult, runMedia } from "../../integrations/sourcePlugins/pluginMedia.ts";
import { type SourceEventLine, validateSourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { whichOnPath } from "../../util/userBin.ts";
import { MINUTE } from "../clock.ts";

const BACKOFF = [5_000, 15_000, MINUTE, 5 * MINUTE];
/** 连上这么久没断，才算稳了。 */
const STABLE = 10 * MINUTE;

export interface Target { key: string; type: "direct" | "group"; label: string; target: Record<string, unknown> | null }
interface Hooks {
  bound?(): string | undefined;
  cursor(account?: string): string | undefined;
  saveCursor(value: string, account?: string): void;
  event(line: SourceEventLine, account?: string): void;
  label(key: string, name: string): void;
  up(account?: string): void;
  /** 断了，或者没连上。tell 是该让主人知道了。 */
  down(why: string, tell: boolean): void;
}

/** 老玄武那套来源插件的外壳：起进程、断了重连、一次性的命令。收发本身都在插件里，这里不碰。 */
export function plugged(id: string, set: Record<string, string | string[] | boolean>, dir: string, backoff = BACKOFF, pollEvery?: number, gmail?: { home: string; apiBase?: string }) {
  const loaded = loadPluginDir(join(officialPluginsDir(), id), "catalog");
  if ("reason" in loaded) throw new Error(`插件 ${id} 读不出来：${loaded.reason}`);
  const plugin = loaded, { source } = plugin.manifest;
  const host = new LocalPluginHost();
  const poll = source.mode === "poll", feishu = id === "feishu-user", ding = id === "dingtalk";
  const env = (cursor = "") => ({
    ...hostBaseEnv(), ...settingsEnv(plugin.manifest.settings ?? [], set), XUANWU_CURSOR: cursor, XUANWU_SOURCE: id,
    ...(gmail ? { HOME: gmail.home, XUANWU_GMAIL_CORE: "1", ...(gmail.apiBase ? { GMAIL_API_BASE: gmail.apiBase } : {}) } : {}),
    ...(feishu ? { FEISHU_STATE_DIR: resolve(dir, id), XUANWU_CORE_WATCH: "1" } : {}),
    ...(ding ? { XUANWU_CORE_WATCH: "1" } : {}),
  });
  const command = (kind: "history" | "send" | "media" | "directory"): ActionCommand => {
    const spec = source[kind];
    if (!spec) throw new Error(`${id} 不支持 ${kind}`);
    return { cwd: plugin.dir, command: spec.command, env: env(), timeoutMs: spec.timeout_ms ?? 30_000 };
  };
  const parse = (text: string): Record<string, unknown> => { try { const row = JSON.parse(text) as unknown; return row && typeof row === "object" ? row as Record<string, unknown> : {}; } catch { return {}; } };

  /** 连不连得上，先查清楚：设置填没填、程序装没装、登没登录。sure 是确定要主人动手的；刚开机忙、没查成的不算，再试几次。 */
  async function problem(): Promise<{ why: string; sure: boolean } | { account: string } | undefined> {
    // 尤其是哪个号是主人本人：不知道就分不清谁在说话，宁可不收。
    const empty = (plugin.manifest.settings ?? []).filter(one => one.required && !set[one.key]?.toString().trim());
    if (empty.length) return { why: `设置里还没填 ${empty.map(one => `${one.key}（${one.label}）`).join("、")}`, sure: true };
    const missing = await missingRequirements(plugin);
    if (feishu && missing.includes("lark-cli")) {
      const why = whichOnPath("lark-cli") ? "lark-cli 装了，但跑不起来" : "没找到 lark-cli";
      return { why: why + "，请在终端运行 npm install -g @larksuite/cli", sure: true };
    }
    if (missing.length) return { why: missing.map(bin => whichOnPath(bin) ? `${bin} 装了，但跑不起来` : `没找到 ${bin}，多半是还没装`).join("；"), sure: missing.some(bin => !whichOnPath(bin)) };
    const check = plugin.manifest.auth?.check;
    if (!check) return undefined;
    const got = await runPluginCommand(plugin, check, { timeoutMs: 30_000, ...(gmail || ding ? { env: env() } : {}) });
    if (got.status === null) return { why: `查登录没查成：${got.error || "太久没回音"}`, sure: false };
    if (gmail) {
      const account = parse(got.stdout).account;
      return got.status === 0 && typeof account === "string" && account ? { account } : { sure: true, why: gmailLogin(plugin.dir) };
    }
    if (ding && got.status === 0) {
      const account = parse(got.stdout).account;
      return typeof account === "string" && watchProfile.test(account) ? { account } : undefined;
    }
    if (feishu && got.status !== 0) {
      const setup = got.stderr.includes("还没配置") ? "还没配置飞书应用，先运行 lark-cli config init --new，再运行" : "飞书还没登录或缺权限，请在终端运行";
      return { sure: true, why: `${setup} lark-cli auth login --scope="${USER_SCOPES.join(" ")}"` };
    }
    return got.status === 0 ? undefined : { sure: true, why: `登录不对：${(got.stderr || got.stdout || got.error || "查不出原因").split("\n")[0]}` };
  }

  return {
    source,
    /** 一直连着收，断了隔一会儿重连，越连不上隔得越久。 */
    listen(hooks: Hooks): () => void {
      let stopped = false, tries = 0, told = false;
      let child: PluginProcess | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const fail = (why: string, tellNow: boolean) => {
        const tell = !told && (tellNow || tries >= 2);
        told ||= tell;
        hooks.down(why, tell);
        timer = setTimeout(() => void connect(), backoff[Math.min(tries++, backoff.length - 1)]);
      };
      const connect = async (): Promise<void> => {
        const result = await problem().catch((error: unknown) => ({ why: String(error), sure: false }));
        if (stopped) return;
        if (result && "why" in result) return fail(result.why, result.sure);
        const account = result?.account;
        const environment = env(hooks.cursor(account));
        const expected = hooks.bound?.();
        if (feishu && expected) Object.assign(environment, { XUANWU_FEISHU_ACCOUNT: expected });
        if (account) Object.assign(environment, gmail ? { XUANWU_GMAIL_ACCOUNT: account } : ding ? { XUANWU_DING_WATCH_ACCOUNT: account } : {});
        const tail = new TailBuffer(2048), startedAt = Date.now();
        let signedOut = "", cursor = "", watchAccount = "", invalid = false, timedOut = false;
        const lines = new JsonlSplitter({ oversize: () => { invalid = true; }, line: text => {
          if (stopped) return;
          const row = parse(text);
          if (row.type === "cursor" && typeof row.cursor === "string") {
            cursor = row.cursor;
            if (feishu && typeof row.watch_account === "string") watchAccount = row.watch_account;
          }
          else if (row.type === "chat_label") hooks.label(String(row.key), String(row.name));
          else if (row.type === "status" && row.state === "auth_required") { signedOut = `登录不对：${String(row.detail ?? "要重新登录")}`; void child?.stop(source.stop_grace_ms ?? 20_000); }
          else {
            const checked = validateSourceEventLine(row);
            if (checked.ok) hooks.event(checked.event, feishu && typeof checked.event.hints.watch_account === "string" ? checked.event.hints.watch_account : account);
            else invalid = true;
          }
        } });
        child = host.launch({ cwd: plugin.dir, command: source.command, env: environment, keepStdinOpen: !poll, onStdout: chunk => lines.push(chunk), onStderr: chunk => tail.push(chunk) });
        if (!poll) hooks.up(account);
        const timeout = poll ? setTimeout(() => { timedOut = true; void child?.stop(5000); }, source.timeout_ms ?? 120_000) : undefined;
        const exit = await child.exited;
        clearTimeout(timeout);
        lines.end();
        child = undefined;
        if (stopped) return;
        if (poll) {
          // 正常退出才算这一轮收完。失败时保留旧游标，已收到的按消息编号去重。
          if (timedOut) return fail("拉取消息太久没回音", false);
          if (signedOut || exit.code !== 0 || exit.signal) {
            const why = tail.text().trim().split("\n").at(-1) ?? "";
            if (gmail && /授权|令牌|401|登录/.test(why)) return fail(gmailLogin(plugin.dir), true);
            if (feishu && why.includes("账号")) return fail("飞书账号已变化。请切回原账号或在聊天设置的 accountKey 指定新账号后重连", true);
            if (feishu && why.includes("open_id")) return fail("没认出飞书本人账号，请在终端运行 lark-cli auth login 重新登录", true);
            return fail(signedOut || `拉取消息失败（退出码 ${exit.code}），请检查网络和登录`, !!signedOut);
          }
          if (invalid || !cursor || feishu && (!watchAccount || !Number.isFinite(Date.parse(cursor)))) return fail("这次消息没收全", false);
          hooks.saveCursor(cursor, account);
          tries = 0; told = false;
          hooks.up(account ?? (watchAccount || undefined));
          timer = setTimeout(() => void connect(), pollEvery ?? source.interval_ms ?? MINUTE);
          return;
        }
        if (Date.now() - startedAt >= STABLE) { tries = 0; told = false; }
        fail(signedOut || `连接断了：${exit.error ?? (tail.text().trim().split("\n").at(-1) || `退出码 ${exit.code}`)}`, !!signedOut);
      };
      void connect();
      // 要让它自己去钉钉那边取消订阅，不能硬杀，不然下次会重复推送。
      return () => { stopped = true; clearTimeout(timer); void child?.stop(source.stop_grace_ms ?? 20_000); };
    },

    /** 翻一个会话在这段时间里最近的几条，旧的在前。 */
    async history(chat: Target, start: number, end: number, limit = 100, watch?: { account: string; signal: AbortSignal }): Promise<{ lines: SourceEventLine[]; error?: string; complete?: boolean }> {
      const lines: SourceEventLine[] = [];
      const spec = command("history");
      const request = { chat: { key: chat.key, type: chat.type, label: chat.label }, reply_target: chat.target, start: new Date(start).toISOString(), end: new Date(end).toISOString(), limit,
        ...(watch ? { watch_account: watch.account, ...(ding ? { require_complete: true } : {}) } : {}) };
      let complete = false, malformed = false;
      const { exit, timedOut, stderr } = await runOneShot(host, spec, `${JSON.stringify(request)}\n`, text => {
        if (watch && text === '{"type":"history_complete"}') { complete = true; return; }
        const checked = validateSourceEventLine(parse(text));
        if (checked.ok) lines.push(checked.event);
        else malformed = true;
      }, watch?.signal);
      lines.sort((a, b) => a.occurred_at < b.occurred_at ? -1 : 1);
      if (timedOut) return { lines, error: "太久没回音" };
      if (exit.code === 0) return { lines, ...(watch ? { complete: complete && !malformed } : {}) };
      if (watch && stderr.includes("incomplete result window")) return { lines, complete: false };
      return { lines, error: exit.error ?? (stderr.split("\n").at(-1) || `退出码 ${exit.code}`) };
    },
    async readMail(request: { query: string } | { thread: string; account: string; watch?: boolean }, signal?: AbortSignal): Promise<SourceEventLine[]> {
      if (!gmail) throw new Error("没有接上 Gmail");
      const lines: SourceEventLine[] = [];
      let invalid = false;
      const spec = { cwd: plugin.dir, command: { executable: "bun", args: ["read.ts"] }, env: env(), timeoutMs: 60_000 };
      const result = await runOneShot(host, spec, JSON.stringify(request), text => {
        const checked = validateSourceEventLine(parse(text));
        if (checked.ok) lines.push(checked.event);
        else invalid = true;
      }, signal);
      if (invalid || result.timedOut || result.exit.code !== 0) throw new Error("邮件没查全，请检查登录和网络");
      return lines;
    },
    send: (key: string, target: Record<string, unknown>, text: string, account?: string): Promise<SendOutcome> => {
      const spec = command("send");
      if (account) spec.env = { ...spec.env, XUANWU_SEND_ACCOUNT: account };
      return runSend(host, spec, { idempotency_key: key, reply_target: target, text });
    },
    media: (ref: string, dir: string): Promise<MediaResult> => runMedia(host, command("media"), ref, dir),
    person: (key: string): Promise<DirectoryResult> => runDirectory(host, command("directory"), [key]),
  };
}

function gmailLogin(dir: string): string {
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  return "请在 Google Cloud 启用 Gmail API，下载桌面应用的 OAuth 客户端，放到 ~/.config/xuanwu-gmail/client.json。在这台电脑的终端运行下面的命令，用浏览器打开它给的链接，允许读取和发送邮件。登录后会自动重连。\n"
    + `BUN_BE_BUN=1 ${quote(process.execPath)} ${quote(join(dir, "auth.ts"))} login`;
}
