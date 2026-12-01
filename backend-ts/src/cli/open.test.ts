import { expect, test } from "bun:test";
import { runOpen } from "./open.ts";

const env = (values: Record<string, string>) => (key: string) => values[key];

test("open builds a one-click link with the installed token and launches the browser", () => {
  const launched: string[][] = [];
  const output = runOpen([], env({}), {
    home: "/home/u", platform: "linux",
    readFile: (path) => { if (path === "/home/u/.local/state/xuanwu/auth_token") return "t+k=\n"; throw new Error("missing"); },
    launch: (command) => { launched.push(command); return true; }
  });
  expect(launched).toEqual([["xdg-open", "http://127.0.0.1:3008/#token=t%2Bk%3D"]]);
  expect(output).toContain("已在浏览器打开");
});

test("open --print only prints and maps wildcard listen addresses to loopback", () => {
  let launched = false;
  const output = runOpen(["--print", "--addr", "0.0.0.0:4000"], env({ XUANWU_AUTH_TOKEN: "abc" }), {
    launch: () => { launched = true; return true; }
  });
  expect(launched).toBe(false);
  expect(output).toContain("http://127.0.0.1:4000/#token=abc");
});

test("open explains what to do when no token exists", () => {
  expect(() => runOpen([], env({}), { home: "/nowhere", readFile: () => { throw new Error("missing"); } })).toThrow("找不到 remote access token");
});
