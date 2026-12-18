/**
 * 钉钉插件进程测试：用假 dws（shell 脚本，构造的输出）驱动 run.ts / history.ts / send.ts，
 * 经玄武宿主（SourcePluginRuntime、LocalPluginHost）入库或分类。不调用真实 dws。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { upsertInboxChat, updateInboxChatActivity } from "../../src/db/repositories/inbox/inboxChats.ts";
import { runSend, type ActionCommand } from "../../src/integrations/sourcePlugins/pluginActions.ts";
import { officialPluginsDir } from "../../src/integrations/sourcePlugins/pluginCatalog.ts";
import { LocalPluginHost } from "../../src/integrations/sourcePlugins/localPluginHost.ts";
import { SourcePluginRuntime } from "../../src/integrations/sourcePlugins/sourcePluginRuntime.ts";
import { countRows, waitFor, withPluginEnv } from "../../src/integrations/sourcePlugins/sourcePluginTestSupport.ts";

const SELF = "od-self";
const T0 = 1793433600000; // 2026-10-31T08:00:00.000Z
const PLUGIN_DIR = join(officialPluginsDir(), "dingtalk");

let bin = "";
let marks = "";
let previousPath: string | undefined;

/** dws event +listen-im 各订阅吐出的构造事件。 */
const LISTEN: Record<string, unknown[]> = {
  "all-direct": [
    { type: "user_im_message_receive_single", message_id: "d1", conversation_id: "cid-direct-a", sender: "张三", sender_open_dingtalk_id: "od-zhang", content: "评审改到周五？", create_time: T0 },
    { type: "user_im_message_receive_single", message_id: "d2", conversation_id: "cid-direct-a", sender: "我", sender_open_dingtalk_id: SELF, content: "可以", create_time: T0 + 60_000 },
    { type: "user_im_message_receive_single", message_id: "d3", conversation_id: "cid-direct-b", sender: "我", sender_open_dingtalk_id: SELF, content: "合同发你了", create_time: T0 + 120_000 },
    { type: "user_im_message_read", event_id: "r1", conversation_id: "cid-direct-a", reader_open_dingtalk_id: "od-zhang", create_time: T0 + 130_000 },
    { type: "user_im_message_recall", message_id: "d1", conversation_id: "cid-direct-a", sender_open_dingtalk_id: "od-zhang", content: "评审改到周五？", create_time: T0 + 140_000 }
  ],
  "at-me": [
    { type: "user_im_message_receive_group", message_id: "g1", conversation_id: "cid-group-1", sender: "李四", sender_open_dingtalk_id: "od-li", content: "@我 报价呢", create_time: T0 + 180_000, quoted_message: { sender: "我", content: "在做了" } }
  ]
};

const HISTORY_OUTPUT = { result: { messages: [
  { messageId: "h2", sender: "张三", senderId: "od-zhang", text: "那就周五", createTime: T0 - 60_000 },
  { messageId: "h1", sender: { name: "我" }, senderId: SELF, text: "评审能挪吗", createTime: T0 - 120_000 }
] } };

/** 假 dws：按子命令记参数、给构造输出；监听进程收到 SIGTERM 时记下自己的 kind（模拟取消订阅）。 */
function writeFakeDws(): void {
  const listenCases = Object.entries(LISTEN).map(([kind, events]) =>
    `      ${kind}) printf '%s\\n' ${events.map((event) => `'${JSON.stringify(event)}'`).join(" ")} ;;`).join("\n");
  const script = `#!/bin/sh
case "$1 $2" in
  "event +listen-im")
    kind="$4"
    # 宿主向进程组、插件向子进程分别发 TERM，退出时只注销一次。
    trap 'trap "" TERM; echo "$kind" >> "${marks}/unsubscribed"; exit 0' TERM
    case "$kind" in
${listenCases}
    esac
    sleep 30 & wait
    ;;
  "chat +conversation-info")
    case "$3" in
      --open-dingtalk-id=*) printf '{"success":true,"result":{"conversationInfo":{"openConversationId":"cid-repair","singleChat":true}}}' ;;
      *) printf '{"success":true,"result":{"conversationInfo":{"title":"项目群"}}}' ;;
    esac
    ;;
  "chat +chat-messages")
    printf '%s\\n' "$@" > "${marks}/history-args"
    case "$3" in
      --open-dingtalk-id=peer) printf '{"complete":true,"hasMore":false,"failedCount":0,"messages":[{"conversationId":"cid-repair","messageId":"recovered","createTime":1793433600000,"senderId":"peer","text":"test"}]}' ;;
      *) printf '%s' '${JSON.stringify(HISTORY_OUTPUT)}' ;;
    esac
    ;;
  "chat +messages-add-emoji")
    printf '%s\\n' "$@" > "${marks}/reaction-args"
    case "$4" in
      --msg-id=missing-receipt) printf '{}' ;;
      --msg-id=rejected) printf '{"success":false,"code":"InvalidParameter","message":"msg not found"}'; exit 1 ;;
      --msg-id=network) printf 'dial tcp: i/o timeout' >&2; exit 1 ;;
      *) printf '{"success":true,"result":{"messageId":"original"}}' ;;
    esac
    ;;
  "chat message")
    printf '%s\\n' "$@" > "${marks}/send-args"
    case "$5" in
      *SIGNAL*) kill -TERM $$ ;;
      *FAIL*) echo "rejected" >&2; exit 4 ;;
    esac
    printf '{"result":{"messageId":"msg-sent-1"}}'
    ;;
  *) exit 0 ;;
esac
`;
  writeFileSync(join(bin, "dws"), script);
  chmodSync(join(bin, "dws"), 0o755);
}

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "xuanwu-fake-dws-"));
  marks = mkdtempSync(join(tmpdir(), "xuanwu-fake-dws-marks-"));
  writeFakeDws();
  previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath ?? ""}`;
});

afterEach(() => {
  process.env.PATH = previousPath;
  rmSync(bin, { recursive: true, force: true });
  rmSync(marks, { recursive: true, force: true });
});

function lines(path: string): string[] {
  return readFileSync(path, "utf8").trim().split("\n");
}

describe("dingtalk plugin via the host", () => {
  test("stream: my direct messages land in the original conversation; read and recall are dropped; stop unsubscribes", async () => {
    await withPluginEnv(async (env) => {
      const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
      await runtime.registry.install("dingtalk");
      runtime.registry.updateSettings("dingtalk", { values: { DWS_SELF_ID: SELF } });
      await runtime.enable("dingtalk");
      await waitFor(() => countRows(env.db, "select count(*) n from external_events where source='dingtalk'") >= 4, 10_000, "dingtalk events");
      await waitFor(() => countRows(env.db, "select count(*) n from inbox_chats where label='项目群'") === 1, 10_000, "group title");
      await runtime.stop();

      const chats = env.db.sqlite.query<{ chat_key: string; chat_type: string; label: string; reply_target_json: string }, []>(
        "select chat_key, chat_type, label, reply_target_json from inbox_chats where source='dingtalk' order by chat_key"
      ).all();
      expect(chats.map((chat) => chat.chat_key)).toEqual(["cid-direct-a", "cid-direct-b", "cid-group-1"]);
      expect(chats.some((chat) => chat.chat_key.includes(SELF))).toBe(false);
      const directA = chats[0]!;
      expect(directA).toMatchObject({ chat_type: "direct", label: "张三" });
      expect(JSON.parse(directA.reply_target_json)).toEqual({ chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" });
      // Only my messages seen in this chat so far: no reply target yet (never my own ID).
      expect(JSON.parse(chats[1]!.reply_target_json || "{}")).toEqual({});
      expect(chats[2]!.label).toBe("项目群");
      expect(JSON.parse(chats[2]!.reply_target_json)).toEqual({ chat: "group", conversationId: "cid-group-1" });

      const events = env.db.sqlite.query<{ external_id: string; chat_key: string; is_self: number; content: string }, []>(
        `select e.external_id, c.chat_key, e.is_self, e.content from external_events e join inbox_chats c on c.id = e.inbox_chat_id
         where e.source='dingtalk' order by e.external_id`
      ).all();
      expect(events.map((event) => [event.external_id, event.chat_key, event.is_self])).toEqual([
        ["d1", "cid-direct-a", 0],
        ["d2", "cid-direct-a", 1],
        ["d3", "cid-direct-b", 1],
        ["g1", "cid-group-1", 0]
      ]);
      expect(events.find((event) => event.external_id === "g1")!.content).toContain("> 引用 我：在做了");
      // Each dws listener got SIGTERM and could unsubscribe.
      expect(lines(join(marks, "unsubscribed")).sort()).toEqual(["all-direct", "all-group", "at-me"]);
    });
  }, 20_000);

  test("verified direct peer and a single abandoned gap can be recovered without losing failed writes", async () => {
    await withPluginEnv(async env => {
      const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
      const registry = runtime.registry;
      await registry.install("dingtalk");
      registry.updateSettings("dingtalk", { values: { DWS_SELF_ID: SELF } });
      const chat = upsertInboxChat(env.db, { source: "dingtalk", chat_key: "cid-repair", chat_type: "direct" });
      const repair = (peer: string) => registry.recoverDirectPeer("dingtalk", chat.id, peer, "operator");
      await expect(repair(SELF)).rejects.toThrow();
      expect(await repair("peer")).toEqual({ changed: true });
      expect(await repair("peer")).toEqual({ changed: false });
      await expect(repair("another")).rejects.toThrow("冲突");
      const now = Date.now();
      updateInboxChatActivity(env.db, chat.id, { last_event_at: new Date(now).toISOString() });
      const gap = { start: new Date(now - 5000).toISOString(), end: new Date(now - 1000).toISOString(), abandoned: true, attempts: 3, error: "prior failure" };
      const other = { ...gap, start: new Date(now - 6000).toISOString() };
      registry.saveGaps("dingtalk", [other, gap]);
      await runtime.enable("dingtalk");
      try {
        const supervisor = runtime.supervisor("dingtalk")!;
        const retry = () => supervisor.retryGap(gap.start, gap.end, chat.id);
        const request = {
          chat: { key: chat.chat_key, type: "direct" as const, label: "" },
          reply_target: { openDingtalkId: "peer", conversationId: chat.chat_key, chat: "direct" },
          start: gap.start, end: gap.end, limit: 1, require_complete: true
        };
        expect(await runtime.history("dingtalk", request)).toMatchObject({ ok: false, stored: 0 });
        expect(await runtime.history("dingtalk", { ...request, limit: 100, chat: { ...request.chat, label: "AI听记助手" } })).toMatchObject({ ok: false, stored: 0 });
        expect(await supervisor.retryGap(other.start, other.end, chat.id + 1000)).toMatchObject({ failures: 1, calls: 0 });
        env.db.sqlite.exec("create trigger fail_recovery before insert on external_events when new.external_id='recovered' begin select raise(abort,'database is locked'); end");
        expect(await retry()).toMatchObject({ failures: 1 });
        expect(supervisor.gaps()).toEqual([{ ...other, attempts: 4, error: expect.stringContaining("outside") }, { ...gap, attempts: 4, error: expect.stringContaining("failed to store") }]);
        env.db.sqlite.exec("drop trigger fail_recovery");
        expect(await retry()).toMatchObject({ failures: 0, stored: 1 });
        expect(supervisor.gaps()).toEqual([{ ...other, attempts: 4, error: expect.stringContaining("outside") }]);
        expect(await supervisor.retryGap(other.start, other.end, chat.id)).toMatchObject({ results: [{ result: { duplicates: 1 } }] });
        expect(countRows(env.db, "select count(*) n from external_events where external_id='recovered'")).toBe(1);
      } finally { await runtime.stop(); }
    });
  });
  test("history: request goes to +chat-messages by peer; my own messages come back as is_self", async () => {
    await withPluginEnv(async (env) => {
      const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
      await runtime.registry.install("dingtalk");
      runtime.registry.updateSettings("dingtalk", { values: { DWS_SELF_ID: SELF } });
      await runtime.enable("dingtalk");
      const result = await runtime.history("dingtalk", {
        chat: { key: "cid-direct-a", type: "direct", label: "张三" },
        reply_target: { chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" },
        start: "2026-10-30T00:00:00.000Z", end: "2026-10-31T08:00:00.000Z", limit: 20
      });
      await runtime.stop();
      expect(result).toMatchObject({ ok: true, stored: 2, pending: 0 });
      expect(lines(join(marks, "history-args"))).toEqual([
        "chat", "+chat-messages", "--open-dingtalk-id=od-zhang",
        "--start=2026-10-30T00:00:00.000Z", "--end=2026-10-31T08:00:00.000Z",
        "--order=desc", "--page-all", "--page-limit=5", "--max-results=20", "--no-reactions", "--format=json"
      ]);
      const rows = env.db.sqlite.query<{ external_id: string; chat_key: string; is_self: number; origin: string; inbox_status: string }, []>(
        `select e.external_id, c.chat_key, e.is_self, e.origin, e.inbox_status from external_events e join inbox_chats c on c.id = e.inbox_chat_id
         where e.source='dingtalk' and e.external_id like 'h%' order by e.external_id`
      ).all();
      expect(rows).toEqual([
        { external_id: "h1", chat_key: "cid-direct-a", is_self: 1, origin: "history", inbox_status: "context" },
        { external_id: "h2", chat_key: "cid-direct-a", is_self: 0, origin: "history", inbox_status: "context" }
      ]);
    });
  }, 20_000);
});

describe("dingtalk send.ts", () => {
  const spec = (): ActionCommand => ({
    cwd: PLUGIN_DIR,
    command: { executable: "bun", args: ["send.ts"] },
    env: { PATH: process.env.PATH ?? "", DWS_SELF_ID: SELF },
    timeoutMs: 15_000
  });
  const target = { chat: "direct", openDingtalkId: "od-zhang", conversationId: "cid-direct-a" };

  test("sent: content and idempotency key go to dws as --flag=value; receipt carries the message id", async () => {
    const outcome = await runSend(new LocalPluginHost(), spec(), { idempotency_key: "act-7:send", reply_target: target, text: "-周五可以", quote_ref: "" });
    expect(outcome).toEqual({ kind: "sent", providerMessageRef: "msg-sent-1" });
    expect(lines(join(marks, "send-args"))).toEqual([
      "chat", "message", "send", "--open-dingtalk-id=od-zhang", "--content=-周五可以", "--idempotency-key=act-7:send"
    ]);
  }, 20_000);

  test("开工只贴原生 OK，原消息 ID 不作为代发回执", async () => {
    const request = { reaction: "OK" as const, idempotency_key: "issue-start-ok:7", text: "", reply_target: { conversationId: "cid", messageId: "original" } };
    expect(await runSend(new LocalPluginHost(), spec(), request)).toEqual({ kind: "sent", providerMessageRef: "" });
    expect(lines(join(marks, "reaction-args"))).toEqual([
      "chat", "+messages-add-emoji", "--conversation-id=cid", "--msg-id=original", "--emoji=OK", "--yes", "--format=json"
    ]);
    request.reply_target.messageId = "missing-receipt";
    expect((await runSend(new LocalPluginHost(), spec(), request)).kind).toBe("unknown");
    // 钉钉明确拒绝（消息不存在、参数不对）：没贴上，可以重试，不当成「结果未知」去打扰主人。
    request.reply_target.messageId = "rejected";
    expect((await runSend(new LocalPluginHost(), spec(), request)).kind).toBe("failed");
    // 没拿到钉钉答复（网络超时）：可能已经贴上，仍是结果未知。
    request.reply_target.messageId = "network";
    expect((await runSend(new LocalPluginHost(), spec(), request)).kind).toBe("unknown");
  });

  test("dws failure is not-sent; dws killed by a signal is unknown; bad requests never reach dws", async () => {
    const host = new LocalPluginHost();
    const failed = await runSend(host, spec(), { idempotency_key: "k1", reply_target: target, text: "FAIL" });
    expect(failed.kind).toBe("failed");
    const unknown = await runSend(host, spec(), { idempotency_key: "k2", reply_target: target, text: "SIGNAL" });
    expect(unknown.kind).toBe("unknown");
    rmSync(join(marks, "send-args"), { force: true });
    const rejected = await runSend(host, spec(), { idempotency_key: "k3", reply_target: { chat: "group" }, text: "hi" });
    expect(rejected).toMatchObject({ kind: "failed" });
    expect(() => readFileSync(join(marks, "send-args"))).toThrow();
  }, 30_000);
});


describe("dingtalk media.ts", () => {
  for (const mode of ["localPath", "fallback", "outside", "symlink", "resource"]) {
    test(`media uses relative output and outDir cwd: ${mode}`, async () => {
      const outDir = join(marks, "downloads");
      writeFileSync(join(bin, "dws"), `#!/bin/sh
[ "$PWD" = "${outDir}" ] || exit 21
case "$2" in
  +messages-mget)
    case " $* " in *" --output-dir=. "*) ;; *) exit 22 ;; esac
    ${mode === "resource" ? "exit 1" : ""}
    ;;
  +messages-resource-download)
    case " $* " in *" --output=./ "*) ;; *) exit 23 ;; esac
    ;;
esac
printf data > 'chosen file.txt'
printf unrelated > stray.txt
${mode === "symlink" ? "ln -s ../outside.txt link.txt" : ""}
printf '%s' '${JSON.stringify(mode === "fallback" || mode === "resource" ? {} : {
        resourceDownloads: { downloads: [{ localPath: mode === "outside" ? "../outside.txt" : mode === "symlink" ? "link.txt" : "chosen file.txt", sizeBytes: 4 }] },
        messages: [{ resourceRefs: [{ name: "chosen file.txt" }] }]
      })}'
`);
      writeFileSync(join(marks, "outside.txt"), "outside");
      const proc = Bun.spawn([process.execPath, join(PLUGIN_DIR, "media.ts")], {
        env: { ...process.env, PATH: `${bin}:${previousPath ?? ""}` },
        cwd: PLUGIN_DIR, stdin: "pipe", stdout: "pipe", stderr: "pipe"
      });
      proc.stdin.write(JSON.stringify({ ref: { message_id: "msg-1", conversation_id: "cid-1", ...(mode === "resource" ? { media_id: "@abc" } : {}) }, out_dir: outDir }));
      proc.stdin.end();
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      if (mode === "outside" || mode === "symlink") {
        expect(code).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toBe("dws 没有下载到文件\n");
      } else {
        expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
        const files = stdout.trim().split("\n").map((line) => JSON.parse(line));
        expect(files.map((file) => file.path).sort()).toEqual(mode === "localPath" ? ["chosen file.txt"] : ["chosen file.txt", "stray.txt"]);
        expect(readFileSync(join(outDir, files[0].path), "utf8")).toBeTruthy();
      }
    });
  }
});
