/**
 * 飞书（本人）插件进程测试：用假 lark-cli（shell 脚本，构造的输出）驱动 run.ts / history.ts / send.ts，
 * 经玄武宿主（SourcePluginRuntime、LocalPluginHost）入库或分类。不调用真实 lark-cli。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSend, type ActionCommand } from "../../src/integrations/sourcePlugins/pluginActions.ts";
import { officialPluginsDir } from "../../src/integrations/sourcePlugins/pluginCatalog.ts";
import { LocalPluginHost } from "../../src/integrations/sourcePlugins/localPluginHost.ts";
import { SourcePluginRuntime } from "../../src/integrations/sourcePlugins/sourcePluginRuntime.ts";
import { countRows, waitFor, withPluginEnv } from "../../src/integrations/sourcePlugins/sourcePluginTestSupport.ts";

const SELF = "ou_self";
const T0 = 1793433600000; // 2026-10-31T08:00:00.000Z
const PLUGIN_DIR = join(officialPluginsDir(), "feishu-user");

let bin = "";
let marks = "";
let home = "";
let previousPath: string | undefined;
let previousHome: string | undefined;

const user = (id: string, name: string) => ({ id, name, sender_type: "user" });
/** `im +messages-search` 各范围返回的构造消息。 */
const SEARCH: Record<string, unknown[]> = {
  p2p: [
    { message_id: "om_d1", chat_id: "oc_direct_a", chat_type: "p2p", chat_partner: { open_id: "ou_zhang", name: "张三" }, content: "评审改到周五？", create_time: String(T0), sender: user("ou_zhang", "张三") },
    { message_id: "om_d2", chat_id: "oc_direct_a", chat_type: "p2p", chat_partner: { open_id: "ou_zhang", name: "张三" }, content: "可以", create_time: String(T0 + 60_000), sender: user(SELF, "我") },
    // My direct chat with Xuanwu's bot, which is a different Feishu app from lark-cli's (open_id not recognisable)
    // and is not configured in FEISHU_BOT_CHATS: the bot's reply gives it away.
    { message_id: "om_bot1", chat_id: "oc_bot_dm", chat_type: "p2p", chat_partner: { open_id: "ou_xuanwu_bot", name: "玄武" }, content: "批准 12", create_time: String(T0 + 90_000), sender: user(SELF, "我") },
    { message_id: "om_bot2", chat_id: "oc_bot_dm", chat_type: "p2p", chat_partner: { open_id: "ou_xuanwu_bot", name: "玄武" }, content: "已批准", create_time: String(T0 + 95_000), sender: { id: "ou_xuanwu_bot", name: "玄武", sender_type: "app" } },
    // A direct chat where only I have spoken so far: not confirmed as human yet, held back.
    { message_id: "om_u1", chat_id: "oc_unknown_dm", chat_type: "p2p", chat_partner: { open_id: "ou_unknown" }, content: "在吗", create_time: String(T0 + 100_000), sender: user(SELF, "我") }
  ],
  group: [
    { message_id: "om_g1", chat_id: "oc_group_1", chat_type: "group", chat_name: "项目群", content: "@你 报价呢", create_time: String(T0 + 120_000), sender: user("ou_li", "李四") }
  ]
};

const HISTORY = { ok: true, data: { messages: [
  { message_id: "om_h2", chat_id: "oc_direct_a", content: "那就周五", create_time: String(T0 - 60_000), sender: user("ou_zhang", "张三") },
  { message_id: "om_h1", chat_id: "oc_direct_a", content: "评审能挪吗", create_time: String(T0 - 120_000), sender: user(SELF, "我") }
] } };

/** 假 lark-cli：按子命令记参数、给构造输出；send 从 stdin 读正文。 */
function writeFakeLark(): void {
  const envelope = (messages: unknown[]) => `'${JSON.stringify({ ok: true, data: { messages } })}'`;
  const script = `#!/bin/sh
case "$1 $2" in
  "auth status") printf '%s' '{"identities":{"user":{"openId":"${SELF}"}}}' ;;
  "api GET") printf '%s' '{"code":0,"bot":{"open_id":"ou_lark_cli_own_bot"}}' ;;
  "im +messages-search")
    printf '%s\\n' "$@" >> "${marks}/search-args"
    case "$3" in
      --chat-type=p2p) printf '%s' ${envelope(SEARCH.p2p!)} ;;
      --chat-type=group) printf '%s' ${envelope(SEARCH.group!)} ;;
      *) printf '%s' '{"ok":true,"data":{"messages":[]}}' ;;
    esac
    ;;
  "im +chat-messages-list")
    printf '%s\\n' "$@" > "${marks}/history-args"
    printf '%s' '${JSON.stringify(HISTORY)}'
    ;;
  "im +messages-send")
    printf '%s\\n' "$@" > "${marks}/send-args"
    body=$(cat)
    printf '%s' "$body" > "${marks}/send-body"
    case "$body" in
      *NETWORK*) echo "network error" >&2; exit 4 ;;
      *DENIED*) echo "no permission" >&2; exit 1 ;;
    esac
    printf '%s' '{"ok":true,"data":{"message_id":"om_sent_1"}}'
    ;;
  *) exit 0 ;;
esac
`;
  writeFileSync(join(bin, "lark-cli"), script);
  chmodSync(join(bin, "lark-cli"), 0o755);
}

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "xuanwu-fake-lark-"));
  marks = mkdtempSync(join(tmpdir(), "xuanwu-fake-lark-marks-"));
  writeFakeLark();
  previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath ?? ""}`;
  // run.ts keeps its direct-chat book under $HOME; never touch the real one.
  home = mkdtempSync(join(tmpdir(), "xuanwu-fake-lark-home-"));
  previousHome = process.env.HOME;
  process.env.HOME = home;
});

afterEach(() => {
  process.env.PATH = previousPath;
  process.env.HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
  rmSync(marks, { recursive: true, force: true });
});

describe("feishu-user plugin via the host", () => {
  test("poll: chats keyed by chat_id, my messages flagged, other-app bot chat and unconfirmed chat skipped without config, cursor saved", async () => {
    await withPluginEnv(async (env) => {
      const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
      await runtime.registry.install("feishu-user");
      runtime.registry.updateSettings("feishu-user", { values: { FEISHU_SELF_OPEN_ID: SELF } });
      await runtime.enable("feishu-user");
      await waitFor(() => (runtime.registry.get("feishu-user")?.cursor ?? "") !== "", 10_000, "feishu-user cursor");
      await runtime.stop();

      const events = env.db.sqlite.query<{ external_id: string; chat_key: string; chat_type: string; is_self: number }, []>(
        `select e.external_id, c.chat_key, c.chat_type, e.is_self from external_events e join inbox_chats c on c.id = e.inbox_chat_id
         where e.source='feishu-user' order by e.external_id`
      ).all();
      expect(events.map((event) => [event.external_id, event.chat_key, event.chat_type, event.is_self])).toEqual([
        ["om_d1", "oc_direct_a", "direct", 0],
        ["om_d2", "oc_direct_a", "direct", 1],
        ["om_g1", "oc_group_1", "group", 0]
      ]);
      expect(countRows(env.db, "select count(*) n from inbox_chats where source='feishu-user' and chat_key in ('oc_bot_dm','oc_unknown_dm')")).toBe(0);
      expect(JSON.parse(readFileSync(join(home, ".config", "xuanwu-feishu-user", "chats.json"), "utf8"))).toEqual({ bots: ["oc_bot_dm"], peers: ["oc_direct_a"] });
      const chat = env.db.sqlite.query<{ label: string; reply_target_json: string }, []>(
        "select label, reply_target_json from inbox_chats where source='feishu-user' and chat_key='oc_direct_a'"
      ).get()!;
      expect(chat.label).toBe("张三（飞书单聊）");
      expect(JSON.parse(chat.reply_target_json)).toEqual({ chat_id: "oc_direct_a" });
      expect(Number.isNaN(Date.parse(runtime.registry.get("feishu-user")!.cursor ?? ""))).toBe(false);
      const searches = readFileSync(join(marks, "search-args"), "utf8");
      expect(searches).toContain("--as=user");
      expect(searches).not.toContain("--as=bot");
    });
  }, 20_000);

  test("history: reads the chat as the user; my own messages come back as is_self", async () => {
    await withPluginEnv(async (env) => {
      const runtime = new SourcePluginRuntime({ db: env.db, roots: [{ dir: officialPluginsDir(), origin: "catalog" }], log: () => {} });
      await runtime.registry.install("feishu-user");
      runtime.registry.updateSettings("feishu-user", { values: { FEISHU_SELF_OPEN_ID: SELF } });
      await runtime.enable("feishu-user");
      const result = await runtime.history("feishu-user", {
        chat: { key: "oc_direct_a", type: "direct", label: "张三（飞书单聊）" }, reply_target: { chat_id: "oc_direct_a" },
        start: "2026-10-30T00:00:00.000Z", end: "2026-10-31T08:00:00.000Z", limit: 20
      });
      await runtime.stop();
      expect(result).toMatchObject({ ok: true, stored: 2, pending: 0 });
      expect(readFileSync(join(marks, "history-args"), "utf8")).toContain("--chat-id=oc_direct_a");
      const rows = env.db.sqlite.query<{ external_id: string; is_self: number; origin: string }, []>(
        "select external_id, is_self, origin from external_events where source='feishu-user' and external_id like 'om_h%' order by external_id"
      ).all();
      expect(rows).toEqual([
        { external_id: "om_h1", is_self: 1, origin: "history" },
        { external_id: "om_h2", is_self: 0, origin: "history" }
      ]);
    });
  }, 20_000);
});

describe("feishu-user send.ts", () => {
  const spec = (extra: Record<string, string> = {}): ActionCommand => ({
    cwd: PLUGIN_DIR,
    command: { executable: "bun", args: ["send.ts"] },
    env: { PATH: process.env.PATH ?? "", FEISHU_SELF_OPEN_ID: SELF, ...extra },
    timeoutMs: 15_000
  });
  const target = { chat_id: "oc_direct_a" };

  test("sent as the user to the original chat; text goes through stdin; receipt carries the message id", async () => {
    const outcome = await runSend(new LocalPluginHost(), spec(), { idempotency_key: "act-7:send", reply_target: target, text: "@周五可以" });
    expect(outcome).toEqual({ kind: "sent", providerMessageRef: "om_sent_1" });
    const args = readFileSync(join(marks, "send-args"), "utf8").trim().split("\n");
    expect(args).toEqual(["im", "+messages-send", "--chat-id=oc_direct_a", "--as=user", "--text=-", "--idempotency-key=act-7:send", "--format=json"]);
    expect(readFileSync(join(marks, "send-body"), "utf8")).toBe("@周五可以");
  }, 20_000);

  test("network error is unknown; explicit rejection is failed; disabled sending never reaches lark-cli", async () => {
    const host = new LocalPluginHost();
    expect((await runSend(host, spec(), { idempotency_key: "k1", reply_target: target, text: "NETWORK" })).kind).toBe("unknown");
    expect((await runSend(host, spec(), { idempotency_key: "k2", reply_target: target, text: "DENIED" })).kind).toBe("failed");
    rmSync(join(marks, "send-args"), { force: true });
    expect((await runSend(host, spec({ FEISHU_SEND_AS_USER: "false" }), { idempotency_key: "k3", reply_target: target, text: "hi" })).kind).toBe("failed");
    expect(existsSync(join(marks, "send-args"))).toBe(false);
  }, 30_000);
});
