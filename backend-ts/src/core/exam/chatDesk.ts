import { bench } from "./bench.ts";
import { buildTools } from "../tools.ts";
import type { ChatFact } from "../matters/contracts.ts";
import { recordFacts } from "../matters/store.ts";

/** 一个经核实的单聊渠道。每次 receive 是一封信，信里可以有几条原件。 */
export async function chatDesk() {
  const b = await bench();
  const { core } = b, db = core.store, words = new Map<string, string>(), audience = new Map<string, "direct" | "group" | "addressed">();
  core.plug({ id: "sample", actions: [], matterText: (_s, _a, key) => words.get(key), matterAudience: (_s, _a, key) => audience.get(key) ?? audience.get("*") ?? "direct" });
  const use = async (name: string, args: object) => {
    const got = await buildTools(core).find(t => t.name === name)!.execute(crypto.randomUUID(), args as never, undefined, undefined, undefined as never);
    return (got.content[0] as { text: string }).text;
  };
  let n = 0;
  const receive = async (texts: string[], extra: Partial<ChatFact> = {}, from: "other" | "feed" | "self" = extra.origin === "owner" ? "feed" : "other") => {
    const turn = await b.turn(from, texts.join("\n"), { name: "甲" }), mail = turn.mails[0], owner = extra.origin === "owner";
    if (from === "other") { mail.sender = "sample:p"; db.run("update inbox set sender=? where id=?", mail.sender, mail.id); }
    const ids = texts.flatMap(text => {
      b.clock.set(b.clock.now() + 1000);
      const nativeId = "m" + ++n;
      words.set(nativeId, text);
      return recordFacts(db, [{ v: 1, source: "sample", accountKey: "me", kind: "chat", nativeId, revision: "1", origin: "other", chatKey: "room",
        actorKey: owner ? "self" : "p", recipientKey: owner ? "p" : "me", direction: owner ? "outgoing" : "incoming",
        occurredAt: b.clock.now(), receivedAt: b.clock.now(), ref: "sample:" + nativeId, text, ...extra }], { inboxIds: [mail.id] });
    });
    return { turn, mail, ids };
  };
  const all = (q: string) => db.all(q);
  const snapshot = () => Object.fromEntries(["todos", "matters", "matter_events", "matter_obligations", "matter_links", "jobs", "grants", "matter_outbox"].map(t => [t, all("select * from " + t)]));
  const told = () => all("select text from conversation where how='proactive'");
  const track = (sourceId: number, goal: string, more = {}) => use("update_matter", { operation: "track", sourceId, goal, reason: "同事的请求", ...more });
  const save = (title: string, more = {}) => use("save_todo", { title, want: title, next: "wait_for", next_step: "看结果", ...more });
  return { b, core, db, use, receive, all, snapshot, told, track, save, audience, words };
}
