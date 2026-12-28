import { expect, test } from "bun:test";
import { bench } from "../exam/bench.ts";
import { Devices } from "./devices.ts";
import { Pusher } from "./push.ts";

for (const first of [true, false]) test("稍后时不推送，到期只提醒一次，之前" + (first ? "已提醒过" : "没提醒过"), async () => {
  const lab = await bench(), { core, clock } = lab;
  const devices = new Devices(lab.dir, clock), { device, token } = devices.add("测试手机", "phone");
  devices.owner(new Request("http://localhost", { headers: { authorization: "Bearer " + token } }));
  devices.setPush(device.id, { token: "test", at: clock.now(), told: [] });
  const sent: string[] = [];
  const sender = { health: { status: "ready" as const, last_failure_at: null, next_attempt_at: null },
    async send(_token: string, id: string) { sent.push(id); return "OK" as const; } };
  const check = async () => {
    const pusher = new Pusher({ core, devices, settings: { sender, settle: 0 }, online: () => false, here: () => false,
      asks: () => [], plugged: () => [] });
    try { pusher.check(); await Bun.sleep(15); } finally { pusher.close(); }
  };
  try {
    const turn = await lab.turn("other", "请上线");
    core.gate.request("deploy_production", { project: "测试", version: "1" }, turn);
    core.record("proactive", "测试 1 要上线，等你点头", "主动", turn);
    const ref = "A" + core.gate.open()[0].id, decision = core.snoozes.options(ref)!.decision;
    if (first) { await check(); expect(sent.splice(0)).toEqual([ref]); }
    core.snoozes.change(decision.subjectKey, decision.version, clock.now() + 60_000);
    await check();
    expect(sent).toEqual([]);
    clock.set(clock.now() + 60_000);
    core.snoozes.tick();
    await check(); await check();
    expect(sent).toEqual([ref]);
  } finally { lab.dispose(); }
});
