import { describe, expect, test } from "bun:test";
import { openDatabase } from "../../db/database.ts";
import { isSqliteContention } from "../../http/errors.ts";
import { approveAndExecuteActionProposal } from "../../http/pi/piActionProposalExecution.ts";
import { getInboxChat, setInboxChatProjectBinding, setInboxChatTier } from "../../db/repositories/inbox/inboxChats.ts";
import { listUserProjectConfirmations } from "../../db/repositories/inbox/inboxProjectConfirmations.ts";
import { runInboxProposalAutonomy } from "../../http/pi/piInboxAutonomyExecution.ts";
import { audits } from "../../http/pi/piInboxAutonomy.testFixture.ts";
import { useProcessTimeZone } from "../../testing/timeZone.ts";
import {
  INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT, maybeSuggestChatProjectBinding, PROJECT_BINDING_SUGGEST_COOLDOWN_MS,
  PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS, respondProjectBindingSuggestion
} from "./projectBindingSuggestion.ts";
import { approveAsUser, bindingFixture, bindingSuggestions, issueProposal, OTHER_PROJECT } from "./projectBindingSuggestion.testFixture.ts";

useProcessTimeZone("Asia/Shanghai");

// TD-1 7.4 第 3 条：用户对同一会话多次确认同一项目后，提示把会话绑定到该项目。全部为构造数据。
const setup = bindingFixture();
type Fixture = Awaited<ReturnType<typeof setup>>;

async function confirmTimes(f: Fixture, times: number, projectId = "demo-project", chat = "chat-a") {
  for (let i = 0; i < times; i++) await approveAsUser(f, issueProposal(f, projectId, chat).id);
}

describe("evidence: the user's own confirmed projects", () => {
  test("counts user-approved, executed triage issues per final project", async () => {
    const f = await setup();
    await confirmTimes(f, 1);
    // 用户批准前把项目改成另一个：以最终建在哪个项目为准。
    const edited = issueProposal(f, "demo-project");
    await approveAsUser(f, edited.id, { action_edits: { [edited.actions[0]!.id]: { payload: { project_id: OTHER_PROJECT } } } });
    // 还没批准的不算。
    issueProposal(f, "demo-project");
    const rows = listUserProjectConfirmations(f.db, f.chats["chat-a"]!);
    expect(rows.map((row) => [row.project_id, row.count])).toEqual([["demo-project", 1], [OTHER_PROJECT, 1]]);
  });

  test("approvals by the inbox_autonomy system actor do not count", async () => {
    const f = await setup();
    for (let i = 0; i < 3; i++) {
      const result = await runInboxProposalAutonomy(f.context, issueProposal(f).id);
      expect(result.status).toBe("auto_executed");
    }
    expect(listUserProjectConfirmations(f.db, f.chats["chat-a"]!)).toEqual([]);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBe(0);
  });
});

describe("raising the suggestion", () => {
  test("threshold reached raises exactly one suggestion, also when approving through the decision endpoint", async () => {
    const f = await setup();
    expect(PROJECT_BINDING_SUGGEST_MIN_CONFIRMATIONS).toBe(2);
    await confirmTimes(f, 1);
    expect(bindingSuggestions(f)).toHaveLength(0);
    // 第二次批准经 resolveProposalDecision 的钩子直接触发评估。
    await confirmTimes(f, 1);
    const [item, ...rest] = bindingSuggestions(f);
    expect(rest).toHaveLength(0);
    expect(item).toMatchObject({ status: "new", title: "把「chat-a-label」绑定到项目 Demo？", source: "demo-im" });
    expect(item!.summary).toContain("以后这个会话的工程活都归这个项目");
    expect(item!.schema_item).toMatchObject({ inbox_chat_id: f.chats["chat-a"], project_id: "demo-project", confirmations: 2 });
    expect(audits(f.db, INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT)).toHaveLength(1);
    // 不会自己绑定。
    expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "none", project_id: "" });
  });

  test("repeated evaluation and further approvals never duplicate an open suggestion", async () => {
    const f = await setup();
    await confirmTimes(f, 3);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBe(0);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBe(0);
    expect(bindingSuggestions(f)).toHaveLength(1);
    expect(audits(f.db, INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT)).toHaveLength(1);
  });

  test("confirmations for two different projects raise nothing", async () => {
    const f = await setup();
    await confirmTimes(f, 3, "demo-project");
    await confirmTimes(f, 1, OTHER_PROJECT);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBe(0);
    // 第二次批准时已触发过一条（当时只有一个项目）；之后出现别的项目就关掉它，不再提示。
    expect(bindingSuggestions(f, "new")).toHaveLength(0);
  });

  test("another chat's confirmations do not leak", async () => {
    const f = await setup();
    await confirmTimes(f, 1, "demo-project", "chat-a");
    await confirmTimes(f, 1, "demo-project", "chat-b");
    expect(bindingSuggestions(f)).toHaveLength(0);
  });

  test("already bound, excluded or missing project gets no suggestion", async () => {
    const f = await setup();
    const chatA = f.chats["chat-a"]!;
    setInboxChatProjectBinding(f.db, chatA, "demo-project");
    await confirmTimes(f, 2);
    expect(bindingSuggestions(f)).toHaveLength(0);

    setInboxChatProjectBinding(f.db, chatA, "");
    setInboxChatTier(f.db, chatA, "excluded");
    expect(maybeSuggestChatProjectBinding(f.db, chatA)).toBe(0);

    setInboxChatTier(f.db, chatA, "");
    f.db.sqlite.run("delete from projects where id='demo-project'");
    expect(maybeSuggestChatProjectBinding(f.db, chatA)).toBe(0);
    expect(bindingSuggestions(f)).toHaveLength(0);
  });

  test("an open suggestion closes itself once the chat is bound another way", async () => {
    const f = await setup();
    await confirmTimes(f, 2);
    setInboxChatProjectBinding(f.db, f.chats["chat-a"]!, "demo-project");
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBe(0);
    expect(bindingSuggestions(f).map((item) => item.status)).toEqual(["actioned"]);
  });
});

describe("responding", () => {
  test("accept binds the chat as user_bound and closes the suggestion", async () => {
    const f = await setup();
    await confirmTimes(f, 2);
    const item = bindingSuggestions(f)[0]!;
    const result = respondProjectBindingSuggestion(f.db, item.id, true, "owner");
    expect(result).toMatchObject({ applied: true, chat_id: f.chats["chat-a"], project_id: "demo-project", status: "actioned" });
    expect(getInboxChat(f.db, f.chats["chat-a"]!)).toMatchObject({ project_binding: "user_bound", project_id: "demo-project" });
    expect(bindingSuggestions(f).map((row) => row.status)).toEqual(["actioned"]);
    const bound = audits(f.db, "inbox.chat_project_bound");
    expect(bound).toHaveLength(1);
    expect(bound[0]!.actor).toBe("owner");
    expect(() => respondProjectBindingSuggestion(f.db, item.id, true, "owner")).toThrow("已经处理过");
  });

  test("system actors cannot answer", async () => {
    const f = await setup();
    await confirmTimes(f, 2);
    const item = bindingSuggestions(f)[0]!;
    for (const actor of ["inbox_autonomy", "system", "pi:agent", ""]) {
      expect(() => respondProjectBindingSuggestion(f.db, item.id, true, actor)).toThrow();
    }
    expect(getInboxChat(f.db, f.chats["chat-a"]!)!.project_binding).toBe("none");
  });

  test("dismiss suppresses the same chat+project for 7 days, then allows again", async () => {
    const f = await setup();
    await confirmTimes(f, 2);
    const item = bindingSuggestions(f)[0]!;
    const dismissedAt = new Date();
    expect(respondProjectBindingSuggestion(f.db, item.id, false, "owner", dismissedAt)).toMatchObject({ applied: false, status: "ignored" });
    expect(getInboxChat(f.db, f.chats["chat-a"]!)!.project_binding).toBe("none");
    await confirmTimes(f, 1);
    const later = new Date(dismissedAt.getTime() + PROJECT_BINDING_SUGGEST_COOLDOWN_MS - 60_000);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!, later)).toBe(0);
    expect(bindingSuggestions(f, "new")).toHaveLength(0);
    const after = new Date(dismissedAt.getTime() + PROJECT_BINDING_SUGGEST_COOLDOWN_MS + 60_000);
    expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!, after)).toBeGreaterThan(0);
    expect(bindingSuggestions(f, "new")).toHaveLength(1);
  });

  test("accepting after the project disappeared does not bind", async () => {
    const f = await setup();
    await confirmTimes(f, 2);
    const item = bindingSuggestions(f)[0]!;
    f.db.sqlite.run("delete from projects where id='demo-project'");
    expect(respondProjectBindingSuggestion(f.db, item.id, true, "owner")).toMatchObject({ applied: false, status: "ignored" });
    expect(getInboxChat(f.db, f.chats["chat-a"]!)!.project_binding).toBe("none");
  });
});

test("生成建议中途失败时一起回滚，下一次评估仍能生成完整建议", async () => {
  const f = await setup();
  await confirmTimes(f, 1);
  f.db.sqlite.run(`create temp trigger reject_shown before insert on pi_action_events
    when new.event_type='inbox.project_binding_suggestion_shown' begin select raise(abort,'test shown failure'); end`);
  await confirmTimes(f, 1);
  expect(bindingSuggestions(f)).toHaveLength(0);
  f.db.sqlite.run("drop trigger reject_shown");
  expect(maybeSuggestChatProjectBinding(f.db, f.chats["chat-a"]!)).toBeGreaterThan(0);
  expect(audits(f.db, INBOX_PROJECT_BINDING_SUGGESTION_SHOWN_EVENT)).toHaveLength(1);
});

test("两个连接在首次写入前交错评估，只生成一条待处理建议", async () => {
  const f = await setup();
  const chat = f.chats["chat-a"]!;
  for (let i = 0; i < 2; i++) {
    await approveAndExecuteActionProposal(f.context, { proposalID: issueProposal(f).id, actor: "user" });
  }
  const second = await openDatabase({ dbPath: f.db.path });
  try {
    second.sqlite.run("pragma busy_timeout=0");
    // 固定交错顺序：第一个连接完成候选查询、即将写入时，第二个连接进入评估。
    let raced = false;
    const sqlite = new Proxy(f.db.sqlite, { get(target, key) {
      if (key === "run") return (...args: Parameters<typeof target.run>) => {
        if (!raced) {
          raced = true;
          try { maybeSuggestChatProjectBinding(second, chat); }
          catch (error) { if (!isSqliteContention(error)) throw error; }
        }
        return target.run(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    maybeSuggestChatProjectBinding({ ...f.db, sqlite }, chat);
    expect(raced).toBe(true);
    expect(maybeSuggestChatProjectBinding(second, chat)).toBe(0);
    expect(bindingSuggestions(f, "new")).toHaveLength(1);
  } finally { second.close(); }
});
