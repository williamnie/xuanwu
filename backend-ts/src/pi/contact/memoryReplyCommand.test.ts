import { describe, expect, test } from "bun:test";
import { getPiMemoryItem } from "../../db/repositories/pi.ts";
import { handleContactCommand } from "../../http/pi/piContactCommands.ts";
import { configure, contactFixture, fromOwner } from "../../http/pi/piContact.testFixture.ts";
import { SOURCE } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import { createBrief, listBriefs } from "../briefs/briefs.ts";
import { rememberInferredMemory } from "../memory/inferredMemory.ts";
import { parseMemoryReplyCommand } from "./memoryReplyCommand.ts";

// 在联系我渠道回复早报"新记住的"（personal-agent-experience 5.2）。全部为构造数据。
useProcessTimeZone("Asia/Shanghai");
const setup = contactFixture("xuanwu-memory-reply-");

describe("回复早报里的新记住的", () => {
  test("记 2 不对 rejects that one, 都对 confirms the rest; only from the owner in the contact chat", async () => {
    const f = await setup();
    configure(f);
    const { written } = rememberInferredMemory(f.db, { source: SOURCE, inboxChatID: f.chats["chat-a"]!, senders: ["u-alice"] }, [
      { text: "u-alice 负责落地页", kind: "person_fact", about: "u-alice", confidence: "medium" },
      { text: "u-alice 周五不上班", kind: "person_fact", about: "u-alice", confidence: "medium" }
    ]);
    await createBrief(f.db, { kind: "manual", deliver: false, write: async () => "正文" });
    const context = { ...f.context, now: () => new Date() };
    expect(await handleContactCommand(context, fromOwner("都对", { senderIDs: ["someone-else"] }))).toEqual({ handled: false });
    const wrong = await handleContactCommand(context, fromOwner("记 2 不对"));
    expect(wrong).toMatchObject({ handled: true });
    const order = listBriefs(f.db, 1)[0]!.facts.memory.recent!.map((item) => item.id);
    expect(getPiMemoryItem(f.db, order[1]!)?.disabled).toBe(1);
    expect(await handleContactCommand(context, fromOwner("都对"))).toEqual({ handled: true, reply: "记下了，1 条都按这个来。" });
    expect(getPiMemoryItem(f.db, order[0]!)?.authorized_by).toBe("contact:telegram");
    expect(await handleContactCommand(context, fromOwner("都对"))).toEqual({ handled: true, reply: "简报里新记住的都已经处理过了。" });
    expect(written).toHaveLength(2);
  });

  test("only exact phrases are commands", () => {
    expect(parseMemoryReplyCommand("都对")).toEqual({ kind: "all_right" });
    expect(parseMemoryReplyCommand("第 3 条不对")).toEqual({ kind: "wrong", index: 3 });
    expect(parseMemoryReplyCommand("记2错了")).toEqual({ kind: "wrong", index: 2 });
    expect(parseMemoryReplyCommand("这些都对吗")).toBeNull();
    expect(parseMemoryReplyCommand("批准 12")).toBeNull();
  });
});
