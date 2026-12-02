import { expect, test } from "bun:test";
import { clickedNoticeId, desktopNoticeSupport, parseDesktopNotice, showDesktopNotice, type DesktopNoticeDeps } from "./desktopNotice.ts";

const notice = { title: "-要你定", body: "发布 <b>功能</b> & \"回归\"", path: "/#/inbox", action: "打开" };
const desktop = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", WAYLAND_DISPLAY: "wayland-0" };
function deps(tools: string[], input: Partial<DesktopNoticeDeps> = {}) {
  const commands: string[][] = [], clicks: Array<[number, string]> = [];
  return { commands, clicks, deps: {
    env: desktop, platform: "linux" as const, which: (name: string) => tools.includes(name) ? `/usr/bin/${name}` : null,
    run: async (command: string[]) => { commands.push(command); return { code: 0, stdout: "(uint32 7,)\n", stderr: "" }; },
    watchClick: (id: number, url: string) => { clicks.push([id, url]); }, ...input
  } satisfies DesktopNoticeDeps };
}

test("Linux 走 D-Bus：文字带引号、正文转义，点通知打开本中心的页面", async () => {
  const f = deps(["gdbus", "notify-send"]);
  await showDesktopNotice("http://hub.test:3008/", notice, f.deps);
  const command = f.commands[0]!;
  expect(command.slice(0, 2)).toEqual(["gdbus", "call"]);
  expect(command).toContain(JSON.stringify("-要你定"));
  expect(command).toContain(JSON.stringify("发布 &lt;b&gt;功能&lt;/b&gt; &amp; \"回归\""));
  expect(f.clicks).toEqual([[7, "http://hub.test:3008/#/inbox"]]);
});

test("没有 gdbus 退回 notify-send；macOS 用 osascript，文字走参数不拼脚本", async () => {
  const plain = deps(["notify-send"]);
  await showDesktopNotice("http://hub.test", notice, plain.deps);
  expect(plain.commands[0]!.slice(-3, -1)).toEqual(["--", "-要你定"]);
  const mac = deps(["osascript"], { platform: "darwin", env: {} });
  await showDesktopNotice("http://hub.test", notice, mac.deps);
  expect(mac.commands[0]!.slice(-3)).toEqual(["--", notice.title, notice.body]);
  expect(mac.commands[0]!.slice(0, -2).join(" ")).not.toContain("要你定");
});

test("没有桌面或没有工具时说明原因；命令失败要报错", async () => {
  expect(desktopNoticeSupport(deps(["gdbus"], { env: {} }).deps)).toEqual({ supported: false, reason: "no_desktop" });
  expect(desktopNoticeSupport(deps([]).deps)).toEqual({ supported: false, reason: "no_tool" });
  expect(desktopNoticeSupport(deps([], { platform: "win32" }).deps)).toEqual({ supported: false, reason: "platform" });
  const broken = deps(["gdbus"], { run: async () => ({ code: 1, stdout: "", stderr: "no server" }) });
  await expect(showDesktopNotice("http://hub.test", notice, broken.deps)).rejects.toThrow("no server");
});

test("节点只接受本中心页面的路径", () => {
  expect(parseDesktopNotice({ ...notice, path: "/#/runs?externalSessionId=codex%3Aabc" }).path).toBe("/#/runs?externalSessionId=codex%3Aabc");
  for (const path of ["", "https://evil.test/", "@evil.test/#/", "/#/a b", "/#/$(id)"]) expect(() => parseDesktopNotice({ ...notice, path })).toThrow();
  expect(() => parseDesktopNotice({ ...notice, title: " " })).toThrow();
});

test("只认点击信号", () => {
  expect(clickedNoticeId("/org/freedesktop/Notifications: org.freedesktop.Notifications.ActionInvoked (uint32 6, 'default')")).toBe(6);
  expect(clickedNoticeId("/org/freedesktop/Notifications: org.freedesktop.Notifications.NotificationClosed (uint32 6, uint32 3)")).toBeNull();
});
