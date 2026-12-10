import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

type NoticePayload = { title: string; body: string; url: string };
export type PetState = "ok" | "undetermined" | "unavailable" | "shown" | "asking" | "denied";

export function requestPet(socketPath: string, notice?: NoticePayload): Promise<PetState | null> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: notice ? "/notify" : "/status", method: notice ? "POST" : "GET",
      signal: AbortSignal.timeout(8_000), agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk) => { body += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        if (res.statusCode === 200 && ["ok", "undetermined", "unavailable", "shown", "asking", "denied"].includes(body)) resolve(body as PetState);
        else reject(new Error(`desktop pet notification failed: ${body.slice(0, 200)}`));
      });
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      // 仅连接前已确定没有接收方时回退；发送后的超时不能重发。
      if (err.code === "ENOENT" || err.code === "ECONNREFUSED" || err.code === "FailedToOpenSocket") resolve(null);
      else reject(err);
    });
    req.end(notice && JSON.stringify(notice));
  });
}

export async function callPetNotifier(platform: NodeJS.Platform, notice?: NoticePayload): Promise<PetState | null> {
  if (platform !== "darwin" && platform !== "linux") return null;
  const home = homedir();
  const dir = join(platform === "darwin" ? join(home, "Library/Application Support") : process.env.XDG_CONFIG_HOME || join(home, ".config"), "xuanwu-pet");
  const socket = join(dir, "notices.sock");
  const reply = await requestPet(socket, notice);
  if (reply !== null || platform !== "darwin") return reply;
  const previous = await readFile(join(dir, "notices-app"), "utf8").catch(() => "");
  const app = [previous, join(home, "Applications/玄武.app"), "/Applications/玄武.app"].find(
    (path) => path.endsWith(".app") && existsSync(join(path, "Contents/Resources/notices-v1")));
  if (!app) return null;
  // 查询能力不唤醒桌宠。真正发送时让 LaunchServices 复用已启动的实例。
  if (!notice) return "ok";
  const child = Bun.spawn(["/usr/bin/open", "-g", app, "--args", "--notification-background"], { stdout: "ignore", stderr: "ignore" });
  if (await child.exited !== 0) return null;
  for (let i = 0; i < 40; i++) {
    await Bun.sleep(100);
    const state = await requestPet(socket, notice);
    if (state !== null) return state;
  }
  return null;
}
