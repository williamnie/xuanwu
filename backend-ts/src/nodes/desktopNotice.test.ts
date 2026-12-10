import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { clickedNoticeId, desktopNoticeSupport, parseDesktopNotice, showDesktopNotice, type DesktopNoticeDeps } from "./desktopNotice.ts";

const notice = { title: "-要你定", body: "发布 <b>功能</b> & \"回归\"", path: "/#/inbox", action: "打开" };
const desktop = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", WAYLAND_DISPLAY: "wayland-0" };
function deps(tools: string[], input: Partial<DesktopNoticeDeps> = {}) {
  const commands: string[][] = [], clicks: Array<[number, string]> = [];
  return { commands, clicks, deps: {
    pet: async () => null, env: desktop, platform: "linux" as const, which: (name: string) => tools.includes(name) ? `/usr/bin/${name}` : null,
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

test("没有 gdbus 退回 notify-send", async () => {
  const plain = deps(["notify-send"]);
  await showDesktopNotice("http://hub.test", notice, plain.deps);
  expect(plain.commands[0]!.slice(-3, -1)).toEqual(["--", "-要你定"]);
});

test("没有桌面或没有工具时说明原因；命令失败要报错", async () => {
  expect(await desktopNoticeSupport(deps(["gdbus"], { env: {} }).deps)).toEqual({ supported: false, reason: "no_desktop" });
  expect(await desktopNoticeSupport(deps([]).deps)).toEqual({ supported: false, reason: "no_tool" });
  expect(await desktopNoticeSupport(deps([], { platform: "win32" }).deps)).toEqual({ supported: false, reason: "platform" });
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

/** 假的通知程序：open 启动后读请求、写回结果。 */
function mac(result: Record<string, string>, code = 0) {
  const calls: Array<{ command: string[]; request: unknown }> = [];
  return { calls, deps: {
    pet: async () => null, platform: "darwin" as const, macApp: () => "/opt/xuanwu.notifier/Xuanwu.app",
    run: async (command: string[]) => {
      const directory = command.at(-1)!;
      calls.push({ command, request: await Bun.file(join(directory, "request.json")).json() });
      if (code === 0) await Bun.write(join(directory, "result.json"), JSON.stringify(result));
      return { code, stdout: "", stderr: code ? "no session" : "" };
    }
  } satisfies DesktopNoticeDeps };
}

test("macOS 用玄武自己的通知程序：内容不进命令行，用完清掉临时目录", async () => {
  const f = mac({ state: "ok" });
  expect(await showDesktopNotice("http://hub.test/", notice, f.deps)).toBe("shown");
  const { command, request } = f.calls[0]!;
  expect(command.slice(0, 4)).toEqual(["/usr/bin/open", "-n", "-g", "/opt/xuanwu.notifier/Xuanwu.app"]);
  expect(command.join(" ")).not.toContain("要你定");
  expect(request).toEqual({ command: "notify", title: notice.title, body: notice.body, url: "http://hub.test/#/inbox" });
  expect(existsSync(command.at(-1)!)).toBe(false);
});

test("macOS 等授权、没权限、出错都不算弹成功", async () => {
  expect(await showDesktopNotice("http://hub.test", notice, mac({ state: "asking" }).deps)).toBe("asking");
  expect(await showDesktopNotice("http://hub.test", notice, mac({ state: "denied" }).deps)).toBe("denied");
  await expect(showDesktopNotice("http://hub.test", notice, mac({ state: "failed", detail: "not allowed" }).deps)).rejects.toThrow("not allowed");
  expect(await desktopNoticeSupport(mac({ state: "undetermined" }).deps)).toEqual({ supported: true, reason: "" });
  expect(await desktopNoticeSupport(mac({ state: "denied" }).deps)).toEqual({ supported: false, reason: "denied" });
  expect(await desktopNoticeSupport(mac({}, 1).deps)).toEqual({ supported: false, reason: "no_desktop" });
  expect(await desktopNoticeSupport({ pet: async () => null, platform: "darwin", macApp: () => null })).toEqual({ supported: false, reason: "no_app" });
});

for (const platform of ["linux", "darwin"] as const) {
  test(`${platform} 桌宠可用时只交给桌宠，保留授权结果`, async () => {
    for (const outcome of ["shown", "asking", "denied"] as const) {
      const f = deps([], { platform, pet: async (_, request) => {
        if (!request) return "ok";
        expect(request.url).toBe("http://hub.test/#/inbox");
        return outcome;
      } });
      expect((await desktopNoticeSupport(f.deps)).supported).toBe(true);
      expect(await showDesktopNotice("http://hub.test", notice, f.deps)).toBe(outcome);
      expect(f.commands).toHaveLength(0);
    }
  });
}
