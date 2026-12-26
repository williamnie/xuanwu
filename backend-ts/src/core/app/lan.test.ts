import { afterEach, expect, test } from "bun:test";
import { closeWeb, lab, openWeb } from "../exam/web.ts";
import { lanAddress } from "./devices.ts";

const ip = (address: string, internal = false) => ({ address, internal, family: "IPv4" as const });
const isolated = { lo0: [ip("127.0.0.1", true), ip("127.0.0.2")], en0: [ip("0.0.0.0"), ip("169.254.2.1")], docker0: [ip("172.17.0.1")] };

test("没连局域网时不出回环地址；多块网卡可以指定这台电脑的地址", () => {
  expect(lanAddress(isolated, "")).toBeUndefined();
  const cards = { ...isolated, en1: [ip("10.1.2.3"), ip("192.168.2.3")] };
  expect(lanAddress(cards, "")).toBe("192.168.2.3");
  expect(lanAddress(cards, "10.1.2.3")).toBe("10.1.2.3");
  for (const wrong of ["127.0.0.1", "localhost", "10.1.2.4", "10.1.2.3:123", "10.1.2.3&token=bad"]) expect(lanAddress(cards, wrong)).toBeUndefined();
});

afterEach(closeWeb);
test("配对地址不可用时，网页告诉主人怎么设置，不给码，不留设备也不开门", async () => {
  const before = process.env.XUANWU_LAN_IP;
  try {
    process.env.XUANWU_LAN_IP = "127.0.0.1";
    const web = await openWeb();
    for (const kind of ["node", "phone", "pet"]) {
      const reply = await web.post("pair", { name: "新设备", kind });
      expect(reply.status).toBe(409);
      const result = await reply.json() as { error: string; uri?: string };
      expect(result.error).toMatch(/局域网.*XUANWU_LAN_IP/);
      expect(result.uri).toBeUndefined();
    }
    expect((await web.state()).devices).toEqual([]);
    expect(lab!.doorUrl()).toBeUndefined();
  } finally {
    if (before === undefined) delete process.env.XUANWU_LAN_IP;
    else process.env.XUANWU_LAN_IP = before;
  }
});
