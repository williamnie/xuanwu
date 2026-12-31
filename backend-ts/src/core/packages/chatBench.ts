import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Bench, bench } from "../exam/bench.ts";
import type { Mail } from "../inbox.ts";
import type { Package } from "../package.ts";
import { chatPackage } from "./chat.ts";
import { fakeDws } from "./chatFixture.ts";

export const ME = "od-self", START = new Date("2027-03-08T10:00").getTime();
export type Said = { id: string; text: string; from?: string; name?: string; chat?: string };

/** 考题用的一套假钉钉：来消息、摆卡、看发了什么。模型一直连不上，只碰程序。 */
export async function chatBench({ quiet = 120, packages = [], account = false }: { quiet?: number; packages?: Package[]; account?: boolean } = {}) {
  const oldPath = process.env.PATH, world = fakeDws(oldPath);
  let n = 0;
  if (account) world.flag("watch-account");
  const b: Bench = await bench(clock => ({ packages: [chatPackage({ plugin: "dingtalk", name: "钉钉", dir: join(world.dir, "data"), work: join(world.dir, "work"), clock, quiet: [quiet, 1500], backoff: [50], catchUpAfter: 50, settings: { on: true, set: { DWS_SELF_ID: ME } } }), ...packages] }));
  const row = (said: Said, chat: string) => ({ message_id: said.id, conversation_id: said.chat ?? chat, sender: said.name ?? "张三", sender_open_dingtalk_id: said.from ?? "od-zhang", content: said.text, create_time: START + ++n * 1000 });
  const live = (kind: string, line: object) => appendFileSync(world.at(`live-${kind}`), `${JSON.stringify(line)}\n`);
  const self = {
    b, world, core: b.core,
    direct: (said: Said) => live("all-direct", row(said, "cid-zhang")),
    group(said: Said, calls = false) {
      const line = { ...row(said, "cid-group"), conversation_title: "项目群" };
      live("all-group", line);
      if (calls) live("at-me", line);
    },
    history: (key: string, rows: Array<Said & { at: number }>) => writeFileSync(world.at(`history-${key}`), JSON.stringify({ messages: rows.map(one => ({ messageId: one.id, sender: one.name ?? "张三", senderId: one.from ?? "od-zhang", text: one.text, createTime: one.at })) })),
    async until<T>(check: () => T, ms = 4000): Promise<NonNullable<T>> {
      for (const end = Date.now() + ms; ;) { const got = check(); if (got) return got; if (Date.now() > end) throw new Error(`等不到：${check}`); await Bun.sleep(15); }
    },
    mails: () => b.core.store.all<Mail>("select * from inbox where who!='result' order by id"),
    letters: async (count: number) => { await self.until(() => self.mails().length >= count); await b.core.loop.idle(); return self.mails(); },
    heard: (text: string) => self.until(() => self.mails().some(mail => mail.body.includes(text))),
    results: () => b.core.store.all<Mail>("select * from inbox where who='result' order by id").map(mail => mail.body),
    act: (args: Record<string, unknown>, turn: Parameters<Bench["core"]["gate"]["request"]>[2]) => b.core.gate.request("dingtalk_send", args, turn),
    read: (chat: string) => b.core.actions.get("dingtalk_read")!.run({ chat }, "", undefined, () => undefined),
    sent: () => world.lines("sent").filter(line => line.startsWith("--content=")),
    /** 张三问了一句，回话的卡摆出来了。 */
    async card(text = "十点") {
      self.direct({ id: "d1", text: "几点开会" });
      const mail = (await self.letters(1)).at(-1)!;
      const turn = await b.turn("other", "几点开会");
      turn.mails = [mail];
      self.act({ chat: "单聊1", text }, turn);
      b.end();
      return mail;
    },
    async close() { b.dispose(); await Bun.sleep(30); process.env.PATH = oldPath; world.remove(); },
  };
  await self.until(() => world.lines("listens").length >= 3);
  return self;
}
export type ChatBench = Awaited<ReturnType<typeof chatBench>>;
