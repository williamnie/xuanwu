/**
 * 在这台电脑上弹系统通知。中心本机和节点共用：网页走局域网 http，浏览器不给系统通知权限，所以由常驻进程来弹。
 *
 * - Linux：直接调桌面通知的 D-Bus 接口（gdbus），点通知打开对应页面；没有 gdbus 时退回 notify-send（不能点）。
 *   不用 notify-send --action：libnotify 0.8.8 会把支持动作的 GNOME 误判成不支持。
 * - macOS：osascript；装了 terminal-notifier 时用它，点通知能打开页面。
 *
 * 文字全部走参数，不拼进脚本或 shell；能打开的只有本中心的页面（中心只下发 `/#/…` 路径，地址用本机已配置的）。
 */
import type { NodeCommandHandler } from "./agent.ts";
import { cleanString, isRecord } from "../util/values.ts";

export type DesktopNotice = { title: string; body: string; path: string; action: string };
export type DesktopNoticeSupport = { supported: boolean; reason: "" | "no_desktop" | "no_tool" | "platform" };
export type DesktopNoticeDeps = {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  run?: (command: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  which?: (name: string) => string | null;
  /** 记下「点了这条通知就打开这个地址」。 */
  watchClick?: (id: number, url: string) => void;
};

const APP_NAME = "玄武";
const RUN_TIMEOUT_MS = 8_000;
const CLICK_LIMIT = 100;
const NOTIFICATIONS = "org.freedesktop.Notifications";
const NOTIFICATIONS_PATH = "/org/freedesktop/Notifications";

export function desktopNoticeSupport(deps: DesktopNoticeDeps = {}): DesktopNoticeSupport {
  const { env = process.env, platform = process.platform, which = Bun.which } = deps;
  if (platform === "darwin") return which("osascript") ? { supported: true, reason: "" } : { supported: false, reason: "no_tool" };
  if (platform !== "linux") return { supported: false, reason: "platform" };
  if (!env.DBUS_SESSION_BUS_ADDRESS || !(env.DISPLAY || env.WAYLAND_DISPLAY)) return { supported: false, reason: "no_desktop" };
  return which("gdbus") || which("notify-send") ? { supported: true, reason: "" } : { supported: false, reason: "no_tool" };
}

export async function showDesktopNotice(hubUrl: string, notice: DesktopNotice, deps: DesktopNoticeDeps = {}): Promise<void> {
  const support = desktopNoticeSupport(deps);
  if (!support.supported) throw new Error(`desktop notifications unavailable: ${support.reason}`);
  const { platform = process.platform, which = Bun.which, run = runCommand, watchClick = openOnClick } = deps;
  const url = `${hubUrl.replace(/\/+$/, "")}${notice.path}`;
  const must = async (command: string[]) => {
    const result = await run(command);
    if (result.code !== 0) throw new Error(`${command[0]} failed: ${result.stderr.trim().slice(0, 200) || `exit ${result.code}`}`);
    return result.stdout;
  };
  if (platform === "darwin") {
    if (which("terminal-notifier")) {
      // 以 [ 或 - 开头的值会被 terminal-notifier 当成语法，前面垫一个零宽空格。
      const text = (value: string) => `​${value}`;
      await must(["terminal-notifier", "-title", text(notice.title), "-message", text(notice.body || notice.title), "-open", url]);
    } else {
      await must(["osascript", "-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run",
        "--", notice.title, notice.body]);
    }
    return;
  }
  // 桌面通知正文支持标签，按文本转义。
  const body = notice.body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (!which("gdbus")) {
    await must(["notify-send", `--app-name=${APP_NAME}`, "--", notice.title, body]);
    return;
  }
  // GVariant 文本格式的字符串与 JSON 字符串兼容；始终带引号，内容不会被当成别的类型。
  const text = (value: string) => JSON.stringify(value); // 数字也写类型：光写 -1 会被当成命令行选项
  const output = await must(["gdbus", "call", "--session", "--dest", NOTIFICATIONS, "--object-path", NOTIFICATIONS_PATH,
    "--method", `${NOTIFICATIONS}.Notify`, text(APP_NAME), "0", text(""), text(notice.title), text(body),
    `["default", ${text(notice.action)}]`, "{}", "int32 -1"]);
  const id = Number(/uint32 (\d+)/.exec(output)?.[1]);
  if (id > 0) watchClick(id, url);
}

/** gdbus monitor 输出里的点击：`…Notifications.ActionInvoked (uint32 6, 'default')`。 */
export function clickedNoticeId(line: string): number | null {
  const match = /\.ActionInvoked \(uint32 (\d+), 'default'\)/.exec(line);
  return match ? Number(match[1]) : null;
}

const clicks = new Map<number, string>();
let monitoring = false;

function openOnClick(id: number, url: string): void {
  clicks.delete(id);
  clicks.set(id, url);
  if (clicks.size > CLICK_LIMIT) clicks.delete(clicks.keys().next().value!);
  if (!monitoring) void monitorClicks().catch(() => undefined);
}

/** 第一条通知后才起监听；进程退出（桌面重启等）后由下一条通知重新拉起。 */
async function monitorClicks(): Promise<void> {
  monitoring = true;
  let stopMonitor = () => {};
  try {
    // GNOME 的点击信号由 gnome-shell 广播，代理只回给发通知的那条连接（gdbus call 早已断开）。
    const gnome = /gnome/i.test(process.env.XDG_CURRENT_DESKTOP ?? "") || await nameHasOwner("org.gnome.Shell");
    const child = Bun.spawn(["gdbus", "monitor", "--session", "--dest", gnome ? "org.gnome.Shell" : NOTIFICATIONS, "--object-path", NOTIFICATIONS_PATH],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    child.unref();
    stopMonitor = () => child.kill();
    process.once("exit", stopMonitor);
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of child.stdout) {
      const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const id = clickedNoticeId(line);
        const url = id === null ? undefined : clicks.get(id);
        if (url === undefined) continue;
        clicks.delete(id!);
        Bun.spawn(["xdg-open", url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
      }
    }
  } finally {
    process.removeListener("exit", stopMonitor);
    monitoring = false;
  }
}

async function nameHasOwner(name: string): Promise<boolean> {
  const result = await runCommand(["gdbus", "call", "--session", "--dest", "org.freedesktop.DBus", "--object-path", "/org/freedesktop/DBus",
    "--method", "org.freedesktop.DBus.NameHasOwner", name]);
  return result.stdout.includes("true");
}

async function runCommand(command: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: RUN_TIMEOUT_MS });
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, stdout, stderr };
}

/** 校验中心下发的内容：限长，路径只能是网页里的页面。 */
export function parseDesktopNotice(value: unknown): DesktopNotice {
  const source = isRecord(value) ? value : {};
  const title = cleanString(source.title).slice(0, 200);
  const path = cleanString(source.path);
  if (!title) throw new Error("notice title is required");
  if (!/^\/#\/[A-Za-z0-9/_?=&%.:~-]*$/.test(path) || path.length > 500) throw new Error("notice path must be a page of this hub");
  return { title, body: cleanString(source.body).slice(0, 600), path, action: cleanString(source.action).slice(0, 40) || "Open" };
}

export const nodeDesktopNoticeHandlers: Record<string, NodeCommandHandler> = {
  "desktop.status": async () => desktopNoticeSupport(),
  "desktop.notify": async (params, agent) => {
    await showDesktopNotice(agent.hubUrl, parseDesktopNotice(params));
    return { ok: true };
  }
};
