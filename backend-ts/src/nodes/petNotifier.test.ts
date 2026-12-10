import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestPet } from "./petNotifier.ts";

test("通过用户的 Unix socket 查询和发送，桌宠退出时允许回退", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pet-test-"));
  const socket = join(dir, "p.sock");
  const received: unknown[] = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/status") return void res.end("ok");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.end("shown");
  });
  try {
    expect(await requestPet(socket)).toBeNull();
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    expect(await requestPet(socket)).toBe("ok");
    const notice = { title: "玄武", body: "<测试>", url: "https://hub.test/#/inbox" };
    expect(await requestPet(socket, notice)).toBe("shown");
    expect(received).toEqual([notice]);
  } finally {
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
