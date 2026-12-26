#!/usr/bin/env bun
import { formatBunVersion } from "../buildInfo.ts";

const command = process.argv[2];
if (command === "--version" || command === "-v") {
  process.stdout.write(formatBunVersion());
} else if (command === "node") {
  await import("./packages/node/main.ts");
} else if (command === "code") {
  await import("./web/code.ts");
} else if (!command || command === "hub" || ["--real", "--dir", "--port", "--door", "--model", "--helper"].includes(command)) {
  await import("./web/main.ts");
} else {
  console.error("用法：xuanwu [hub] [--port 3570] [--door 3572] [--dir 目录] 启动中枢，xuanwu code 取网页登录码，xuanwu node 让这台电脑干活。");
  if (command !== "--help" && command !== "-h") process.exitCode = 2;
}
