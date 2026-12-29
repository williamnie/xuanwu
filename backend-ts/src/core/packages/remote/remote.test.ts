import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppCard, checkAppContract } from "../../../app/appContract.ts";
import type { AppAgentSession, AppAgentSessionList } from "../../../app/appSessionContract.ts";
import type { ContinuationCapability, ContinuationInput, ContinuationUpdate } from "../../../app/sessionContinuationTypes.ts";
import type { FileRules } from "../files.ts";
import { Attachments } from "../../attachments.ts";
import { Store } from "../../db.ts";
import { openEar, type Mouth } from "./ear.ts";
import { forget, remotePackage } from "./remote.ts";
import type { AttentionJudge } from "./attentionModel.ts";

/** 考题：主人自己的 Codex、Claude 停下来，手机和桌宠告诉他一声；他回一句，原话进那个会话。对话文件是真格式，送话的那一头是假的。 */
const CLAUDE = "11111111-aaaa-4aaa-8aaa-111111111111", CODEX = "01a2a1c7-87c5-7e23-b056-43fb3a0ced27";
const MIN = 60_000, START = Date.parse("2026-12-25T10:00:00Z");
let root = "", clock = START;
const packs: Array<{ close?(): void }> = [];
afterEach(() => { for (const pack of packs.splice(0)) pack.close?.(); if (root) rmSync(root, { recursive: true, force: true }); root = ""; clock = START; });
const iso = (at: number) => new Date(at).toISOString();

function computer() {
  root ||= mkdtempSync(join(tmpdir(), "xuanwu-remote-"));
  const home = join(root, "home");
  for (const dir of [".xuanwu/agent-hooks", ".claude/projects/-x", ".codex/sessions/2026/12/25", "网站/.git", "私事"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, "网站/.git/HEAD"), "ref: refs/heads/feat/按钮\n");
  const hook = (agent: string, id: string, cwd: string, prompt: number, stop?: number, end?: number) => writeFileSync(join(home, `.xuanwu/agent-hooks/state-${agent}-${id}.json`),
    JSON.stringify({ session_id: id, cwd: join(home, cwd), prompt_at: iso(prompt), ...(stop ? { stop_at: iso(stop) } : {}), ...(end ? { end_at: iso(end) } : {}) }));
  const claude = (turns: Array<[number, string, string?]>, more: object = {}, id = CLAUDE) => writeFileSync(join(home, `.claude/projects/-x/${id}.jsonl`), turns.flatMap(([at, said, answer]) => [
    { type: "user", entrypoint: "cli", timestamp: iso(at), message: { role: "user", content: said }, ...more },
    ...(answer ? [{ type: "assistant", entrypoint: "cli", timestamp: iso(at + 1000), message: { role: "assistant", content: [{ type: "text", text: answer }] }, ...more }] : []),
  ]).map(row => `${JSON.stringify(row)}\n`).join(""));
  const rollout = join(home, `.codex/sessions/2026/12/25/rollout-2026-12-25T10-00-00-${CODEX}.jsonl`);
  const codex = (said: string, answer: string, meta: object = {}, parts: object[] = []) => writeFileSync(rollout, [
    { type: "session_meta", timestamp: iso(clock), payload: { id: CODEX, originator: "codex_cli_rs", source: "cli", thread_source: "user", ...meta } },
    { type: "response_item", timestamp: iso(clock), payload: { type: "message", role: "user", content: [{ type: "input_text", text: said }, ...parts] } },
    { type: "response_item", timestamp: iso(clock + 1000), payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] } },
  ].map(row => `${JSON.stringify(row)}\n`).join(""));
  const append = (seconds: number, payload: object) => appendFileSync(rollout,
    JSON.stringify({ type: "response_item", timestamp: iso(START + seconds * 1000), payload }) + "\n");
  const codexReply = (seconds: number, text: string, phase = "commentary") =>
    append(seconds, { type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] });
  return { home, hook, claude, codex, append, codexReply };
}

/** 假的送话那一头：记下收到什么，状态由考题摆。 */
function fakeMouth() {
  const sent: ContinuationInput[] = [], answered: unknown[] = [];
  const mouth = {
    can: { can_reply: true, busy: false } as ContinuationCapability, now: undefined as Omit<ContinuationUpdate, "message_id"> | null | undefined, fail: false, sent, answered,
    inspect: async () => mouth.can,
    send: async (input: ContinuationInput) => { sent.push(input); if (mouth.fail) throw new Error("断了"); return { message_id: input.message_id, status: "running" as const }; },
    status: async (id: string) => mouth.now === null ? null : { message_id: id, status: "running" as const, ...mouth.now },
    approve: async (answer: unknown) => { answered.push(answer); mouth.now = { status: "running" }; },
  };
  return mouth satisfies Mouth;
}

async function open(rules: () => FileRules = () => ({}), mouth = fakeMouth(), deviceId?: string, attachments?: () => Attachments, judge?: AttentionJudge) {
  const pc = computer();
  const ear = openEar({ home: pc.home, rules, now: () => clock, mouth: () => mouth });
  let up = true, changed = 0;
  const start = () => {
    const pack = remotePackage({ dir: join(root, "plugin"), now: () => clock, pace: 0, wait: () => 1, attachments, judge,
      sites: () => up ? [{ name: "本机", id: deviceId, commitEvidence: deviceId ? true : undefined, ask: ear.ask }] : [] });
    packs.push(pack);
    pack.open!({ changed: () => { changed++; } } as never);
    return pack;
  };
  let pack = start();
  const beat = async (n = 3) => { for (; n > 0; n--) { pack.tick!(); await Bun.sleep(8); } };
  const cards = async () => { await beat(); const all = pack.phone!.cards(iso); for (const card of all) expect(checkAppContract("app.feed_item.v1", { type: "card", id: card.id, card, at: card.updated_at })).toEqual([]); return all; };
  const session = async (id = `claude:${CLAUDE}`) => { const got = (await pack.phone!.ask(`agent-sessions/${encodeURIComponent(id)}`))?.value as AppAgentSession; expect(checkAppContract("app.agent_session.v1", got)).toEqual([]); return got; };
  const say = async (text: string, key = `phone-${text.length}-${Math.random().toString(36).slice(2, 10)}`, id = `claude:${CLAUDE}`) =>
    (await pack.phone!.ask(`agent-sessions/${encodeURIComponent(id)}/messages`, { text, client_message_id: key }))!.value as { message_id: string; status: string; reason?: string };
  return { ...pc, mouth, beat, cards, session, say, reply: pack.replySession!, press: (card: AppCard, decision: string, choice_id?: string) => pack.phone!.press(card, { decision, choice_id }), changes: () => changed,
    unplug: (yes: boolean) => { up = !yes; }, restart: () => { pack.close?.(); pack = start(); }, phone: () => pack.phone!, page: () => pack.page! };
}

async function withUploads() {
  const o = await open(undefined, undefined, "local", () => uploads);
  const store = new Store(join(root, "store.sqlite"));
  packs.push(store);
  const uploads = new Attachments(join(root, "uploads"), join(root, "work"), store);
  return { o, uploads };
}

test("工作台按消息编号显示已上传的附件，回写前后一致，手机仍只收文字", async () => {
  const { o, uploads } = await withUploads();
  const { id } = await uploads.add(new File(["文件内容"], "说明.txt"));
  o.claude([[START, "之前的问题", "好"]]);
  o.hook("claude", CLAUDE, "网站", START, START + 1000);
  await o.beat();
  const { subject_key, version } = await o.session();
  const sent = await o.reply(subject_key!, version!, "帮忙看下", "file-reply", "desktop", () => true, { files: [id] });
  const read = () => o.page().show!(subject_key!);
  const expected = { uploads: { [sent.message_id]: { text: "帮忙看下", files: [{ id, kind: "file", name: "说明.txt" }] } } };
  expect(await read()).toMatchObject(expected);
  await o.beat();
  o.claude([[START, "之前的问题", "好"], [START + 2000, o.mouth.sent[0].text, "收到了"]]);
  expect(await read()).toMatchObject(expected);
  const phone = await o.session();
  expect(phone.turns.at(-1)).toMatchObject({ message_id: sent.message_id, user: "帮忙看下\n附件：说明.txt" });
  expect(JSON.stringify(phone)).not.toContain(id);
  rmSync(join(root, "uploads", id), { recursive: true });
  expect(await read()).not.toHaveProperty("uploads");
});

test("工作台发送的图片在 Codex 转录多出结束标签时仍只出现一次", async () => {
  const { o, uploads } = await withUploads();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const { id } = await uploads.add(new File([png], "图.png"));
  o.codex("准备好了吗", "好了");
  o.hook("codex", CODEX, "网站", START, START + 1000);
  await o.beat();
  const { subject_key, version } = await o.session(`codex:${CODEX}`);
  const sent = await o.reply(subject_key!, version!, "", "picture-reply", "desktop", () => true, { files: [id] });
  await o.beat();
  expect(o.mouth.sent[0].images).toHaveLength(1);
  o.codex(o.mouth.sent[0].text, "收到", {}, [{ type: "input_text", text: "</image>" }]);
  expect(await o.page().show!(subject_key!)).toMatchObject({
    uploads: { [sent.message_id]: { text: "", files: [{ id, name: "图.png", kind: "image" }] } },
    turns: [{ message_id: sent.message_id, user: "附件：图.png" }],
    messages: [{ turn_seq: 1 }],
  });
});

test("工作台逐条保留同一轮 Codex 进展和最终答复，刷新不重复，手机仍只收最后一条", async () => {
  const o = await open(), key = `codex:${CODEX}`;
  o.codex("帮我核对", "先检查配置。");
  o.hook("codex", CODEX, "网站", START);
  await o.beat();
  const read = async () => (await o.page().show!(key) as AppAgentSession).turns;
  o.append(2, { type: "function_call_output", output: "工具内部输出" });
  o.codexReply(3, "已检查。\n<oai-mem-citation>引用</oai-mem-citation>");
  const progress = [
    { user: "帮我核对", assistant: "先检查配置。", at: iso(START + 1000) },
    { assistant: "已检查。", at: iso(START + 3000) },
  ];
  expect(await read()).toMatchObject(progress);
  o.codexReply(4, "全部通过。", "final_answer");
  o.append(5, { type: "message", role: "user", content: [{ type: "input_text", text: "再检查一次" }] });
  o.codexReply(6, "复查通过。", "final_answer");
  const finished = await read();
  expect(finished).toMatchObject([...progress, { assistant: "全部通过。" }, { user: "再检查一次", assistant: "复查通过。" }]);
  expect(await read()).toEqual(finished);
  expect((await o.session(key)).turns).toMatchObject([{ assistant: "全部通过。" }, { assistant: "复查通过。" }]);
});

test("一轮 Codex 连续更新超过 30 次也保留提问，长回复不丢开头", async () => {
  const o = await open(), key = `codex:${CODEX}`;
  o.codex("检查长文", "开始检查。");
  o.hook("codex", CODEX, "网站", START);
  const replies = [...Array.from({ length: 31 }, (_, i) => `第 ${i + 1} 节已检查`), "开头" + "正文".repeat(8200) + "结尾"];
  for (const [i, text] of replies.entries()) o.codexReply(i + 2, text);
  await o.beat();
  const { turns } = await o.page().show!(key) as AppAgentSession;
  expect(turns[0].user).toBe("检查长文");
  expect(turns.map(t => t.assistant)).toEqual(["开始检查。", ...replies]);
  expect((await o.session(key)).turns[0].assistant).toBe(replies.at(-1)!.slice(-16_000));
});

test("工作台只预览用户消息内嵌的图片，不访问路径或网址，不让大图挤掉文字", async () => {
  const o = await open();
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const urls = ["file:///tmp/example.png", "https://example.org/a.png", "data:image/svg+xml;base64,AAAA", png, "data:image/png;base64," + "A".repeat(1_100_000)];
  o.codex("看这几张图", "好", {}, urls.flatMap(image_url => [
    { type: "input_text", text: '<image name="Image #1">' },
    { type: "input_image", image_url }, { type: "input_text", text: "</image>" }
  ]));
  o.hook("codex", CODEX, "网站", START, START + 1000);
  await o.beat();
  const key = `codex:${CODEX}`;
  expect(await o.page().show!(key)).toMatchObject({ turns: [{ user: expect.stringContaining("看这几张图"), previews: ["", "", "", png, ""] }] });
  expect((await o.session(key)).turns[0]).not.toHaveProperty("previews");
});

test("agy 会话：主人发过的图看得到，只认这段会话自己的上传目录；工作台带图回话时原图一起送去", async () => {
  const { o, uploads } = await withUploads();
  const id = "0113cde1-569c-4e3f-8cad-965bbe7ce253", brain = join(o.home, ".gemini/antigravity-cli/brain", id), own = join(brain, ".user_uploaded");
  for (const dir of [own, join(brain, ".system_generated/logs")]) mkdirSync(dir, { recursive: true });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  writeFileSync(join(own, "图.png"), png);
  writeFileSync(join(own, "大.png"), Buffer.alloc(1_100_000));
  writeFileSync(join(o.home, "私事/合同.png"), png);
  symlinkSync(join(o.home, "私事/合同.png"), join(own, "链接.png"));
  const uris = [join(own, "图.png"), `file://${join(own, "图.png")}`, join(own, "大.png"), join(own, "链接.png"), join(own, "../../../../../私事/合同.png"), join(o.home, "私事/合同.png"), "https://example.org/a.png"];
  writeFileSync(join(brain, ".system_generated/logs/transcript_full.jsonl"), [
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", created_at: iso(START), content: "<USER_REQUEST>\n看图\n</USER_REQUEST>", media: uris.map(uri => ({ mime_type: "image/png", uri })) },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", created_at: iso(START + 1000), content: "看到了" },
  ].map(row => `${JSON.stringify(row)}\n`).join(""));
  o.hook("antigravity", id, "网站", START, START + 1000);
  await o.beat();
  const seen = `data:image/png;base64,${png.toString("base64")}`;
  const { subject_key, version, turns } = await o.session(`antigravity:${id}`);
  expect(turns[0]).not.toHaveProperty("previews");
  expect(await o.page().show!(subject_key!)).toMatchObject({ turns: [{ user: "看图", assistant: "看到了", previews: [seen, seen, "", "", "", "", ""] }] });
  const file = await uploads.add(new File([png], "图.png"));
  await o.reply(subject_key!, version!, "再看这张", "agy-picture", "desktop", () => true, { files: [file.id] });
  await o.beat();
  expect(o.mouth.sent[0].images).toHaveLength(1);
});

test("会话正文先清理末尾引用再截取，超长记忆出处不会挤掉答复", async () => {
  const o = await open();
  o.codex("请核对", "已核对。\n<oai-mem-citation>\n<citation_entries>" + "MEMORY.md:1-2\n".repeat(1500) + "</citation_entries></oai-mem-citation>");
  o.hook("codex", CODEX, "网站", START, START + 1000);
  await o.beat();
  expect((await o.session(`codex:${CODEX}`)).turns.at(-1)?.assistant).toBe("已核对。");
});

test("本人会话停稳半小时后只给静默建议，不替他发起接手", async () => {
  const o = await open(() => ({}), fakeMouth(), "fixture-device");
  o.claude([[START + 1000, "改蓝色", "这一轮做完"]]);
  o.hook("claude", CLAUDE, "网站", START + 1000, START + MIN);
  const hints = () => (o.page().view() as { takeoverHints: Array<{ key: string; project: string }> }).takeoverHints;
  clock = START + 30 * MIN;
  await o.beat();
  expect(hints()).toEqual([]);
  clock = START + 31 * MIN;
  await o.beat();
  expect(hints()).toMatchObject([{ key: expect.stringMatching(/^session:/), project: "网站" }]);
  expect(o.mouth.sent).toHaveLength(0);
  o.hook("claude", CLAUDE, "网站", clock + 1, START + MIN);
  clock += 1000;
  await o.beat();
  expect(hints()).toEqual([]);
});
/** 主人十点说了一句，一分钟后答完。 */
async function stopped(answer = "改好了，按钮现在是蓝色。", judge?: AttentionJudge) {
  const o = await open(undefined, undefined, undefined, undefined, judge);
  await o.beat();
  o.claude([[START + 1000, "把按钮改成蓝色", answer]]);
  o.hook("claude", CLAUDE, "网站", START + 1000, START + MIN);
  return o;
}

test("停下满两分钟没人接着说，出一张卡：哪个 AI、哪个项目、说了什么；在问你的写在问你", async () => {
  const calls: string[][] = [];
  const o = await stopped(undefined, async (request, reply) => { calls.push([request, reply]); return calls.length === 2; });
  clock = START + 2 * MIN;
  expect(await o.cards()).toEqual([]);
  clock = START + 3 * MIN + 1;
  const before = o.changes();
  const [card, ...more] = await o.cards();
  expect(o.changes()).toBeGreaterThan(before);
  expect(more).toEqual([]);
  expect(card).toMatchObject({ id: `agent_session:claude:${CLAUDE}`, kind: "delivered", label: "Claude · 跑完了", headline: "把按钮改成蓝色", body: "改好了，按钮现在是蓝色。", subject_ref: { type: "agent_session", id: `claude:${CLAUDE}` }, updated_at: iso(START + MIN), primary_navigation: { action: "open_session" } });
  expect(card.source).toStartWith("网站 · feat/按钮 · ");
  expect(card.facts).toEqual([{ key: "project", label: "项目", value: "网站" }, { key: "agent", label: "AI", value: "Claude" }]);
  o.claude([[START + 1000, "把按钮改成蓝色", "两种蓝都行，你要深的还是浅的？"]]);
  expect((await o.cards())[0]).toMatchObject({ kind: "decide", tone: "wait", label: "Claude · 在问你" });
  expect(calls).toEqual([["把按钮改成蓝色", "改好了，按钮现在是蓝色。"], ["把按钮改成蓝色", "两种蓝都行，你要深的还是浅的？"]]);
});

test("工作台立即收到本轮回复标记，不等桌宠的两分钟；继续说话后只标下一次答复", async () => {
  const calls: string[][] = [];
  const o = await stopped("改好了，要不要我顺便提交？", async (request, reply) => { calls.push([request, reply]); return calls.length === 2; });
  const key = `claude:${CLAUDE}`;
  const before = o.changes();
  clock = START + MIN;
  expect(await o.cards()).toEqual([]);
  expect(o.changes()).toBeGreaterThan(before);
  expect(o.page().view()).toMatchObject({ asking: 0, sessionMarks: [[key, clock]] });
  clock += 3 * MIN;
  expect((await o.cards())[0]).toMatchObject({ kind: "delivered", tone: "done" });
  expect(await o.page().show!("")).toMatchObject({ sessions: [{ asking: false }] });
  o.hook("claude", CLAUDE, "网站", clock, START + MIN);
  await o.beat();
  expect(o.page().view()).toMatchObject({ sessionMarks: [] });
  o.claude([[START + 1000, "把按钮改成蓝色", "改好了，要不要我顺便提交？"], [clock, "导出文件", "选 CSV 还是 Excel？"]]);
  o.hook("claude", CLAUDE, "网站", clock, clock + MIN);
  clock += 4 * MIN;
  expect((await o.cards())[0]).toMatchObject({ kind: "decide", tone: "wait" });
  expect(o.page().view()).toMatchObject({ asking: 1, sessionMarks: [[key, clock - 3 * MIN]] });
  expect(calls).toEqual([["把按钮改成蓝色", "改好了，要不要我顺便提交？"], ["导出文件", "选 CSV 还是 Excel？"]]);
});

test("Codex 完成卡优先用会话名称，没有名字时读附件后的请求，摘要不带记忆引用", async () => {
  const o = await open();
  await o.beat();
  o.codex("# Files mentioned by the user:\n## codex-clipboard-test.png: /tmp/test.png\n\n## My request:\n把加载动画缩小一点",
    "已缩小到 192px。\n\n<oai-mem-citation>\n<citation_entries>\n" + "MEMORY.md:1-2|note=[demo]\n".repeat(180)
    + "</citation_entries>\n<rollout_ids>\n" + CLAUDE + "\n</rollout_ids>\n</oai-mem-citation>");
  o.hook("codex", CODEX, "网站", START + 1000, START + MIN);
  clock = START + 4 * MIN;
  expect((await o.cards())[0]).toMatchObject({ kind: "delivered", headline: "把加载动画缩小一点", body: "已缩小到 192px。" });
  writeFileSync(join(o.home, ".codex/session_index.jsonl"), [
    { id: CODEX, thread_name: "原名" }, { id: CODEX, thread_name: "缩小视频切换加载动画" }, { id: CLAUDE, thread_name: "别的会话" }
  ].map(row => JSON.stringify(row)).join("\n"));
  expect((await o.cards())[0]).toMatchObject({ headline: "缩小视频切换加载动画", body: "已缩小到 192px。" });
});

test("从桌宠续聊返回的长引用要在截取末尾前去掉，保留真正的结论", async () => {
  const o = await stopped();
  clock = START + 4 * MIN;
  await o.cards();
  await o.say("再核实一次");
  await o.beat();
  clock += 5000;
  const text = "已核对，配置没有变化。<oai-mem-citation>\n<citation_entries>\n" + "MEMORY.md:1-2|note=[demo]\n".repeat(180)
    + "</citation_entries>\n<rollout_ids>\n" + CODEX + "\n</rollout_ids>\n</oai-mem-citation>";
  o.mouth.now = { status: "completed", text };
  expect((await o.cards())[0]).toMatchObject({ kind: "delivered", body: "已核对，配置没有变化。" });
});

test("他接着说了、关掉了、点了先不看，卡就没了；又停一次再提；一天前的不提", async () => {
  const o = await stopped();
  clock = START + 4 * MIN;
  const [card] = await o.cards();
  await o.press(card, "approve");
  expect(await o.cards()).toEqual([]);
  o.restart();
  expect(await o.cards()).toEqual([]);
  o.hook("claude", CLAUDE, "网站", START + 5 * MIN, START + 6 * MIN);
  clock = START + 9 * MIN;
  expect((await o.cards()).length).toBe(1);
  o.hook("claude", CLAUDE, "网站", START + 10 * MIN, START + 6 * MIN);
  expect(await o.cards()).toEqual([]);
  o.hook("claude", CLAUDE, "网站", START + 10 * MIN, START + 11 * MIN);
  clock = START + 14 * MIN;
  expect((await o.cards()).length).toBe(1);
  o.unplug(true);
  expect(await o.cards()).toEqual([]);
  o.unplug(false);
  expect((await o.cards()).length).toBe(1);
  clock = START + 25 * 60 * MIN;
  expect(await o.cards()).toEqual([]);
  clock = START + 14 * MIN;
  o.hook("claude", CLAUDE, "网站", START + 10 * MIN, START + 11 * MIN, START + 12 * MIN);
  expect(await o.cards()).toEqual([]);
});

test("不是他自己聊的不提：程序起的、没他说过话的；不让看的项目不提；插件接上之前就停着的不补提", async () => {
  const o = await open(() => ({ block: [join(root, "home/私事")] }));
  await o.beat();
  clock = START + 10 * MIN;
  o.codex("跑一下", "好了", { originator: "codex_exec", source: "exec" });
  o.hook("codex", CODEX, "网站", START + MIN, START + 2 * MIN);
  o.claude([[START, "跑一下", "好了"]], { entrypoint: "sdk-cli" });
  o.hook("claude", CLAUDE, "网站", START + MIN, START + 2 * MIN);
  expect(await o.cards()).toEqual([]);
  o.codex("跑一下", "好了", { source: { subagent: "review" }, thread_source: "subagent" });
  o.claude([[START, "[ocs wake] 别的 AI 叫它的", "好了"]]);
  o.restart();
  expect(await o.cards()).toEqual([]);
  o.codex("真是我说的", "好了");
  o.hook("codex", CODEX, "私事", START + MIN, START + 2 * MIN);
  expect(await o.cards()).toEqual([]);
  o.hook("codex", CODEX, "网站", START + MIN, START + 2 * MIN);
  expect((await o.cards()).map(card => card.headline)).toEqual(["真是我说的"]);
  // 拔掉再接上，之前停着的就算了；只是重启的，照样提。
  o.restart();
  expect((await o.cards()).length).toBe(1);
  forget(join(root, "plugin"));
  o.restart();
  expect(await o.cards()).toEqual([]);
});

test("点开看得到他说的和它答的；列表里也有；没有的会话、别的地址不答", async () => {
  const o = await stopped();
  o.claude([[START - MIN, "先看看登录页", "看完了"], [START + 1000, "把按钮改成蓝色", "密钥是 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789，改好了"]]);
  await o.beat();
  const got = await o.session();
  expect(got.turns.map(turn => turn.user)).toEqual(["先看看登录页", "把按钮改成蓝色"]);
  expect(got.turns[1].assistant).toContain("改好了");
  expect(JSON.stringify(got)).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(got).toMatchObject({ agent: "claude", project: "网站", branch: "feat/按钮", open: true, resume_command: `claude --resume ${CLAUDE}`, continuation: { can_reply: true }, messages: [] });
  const list = (await o.phone().ask("agent-sessions"))!.value;
  expect(checkAppContract("app.agent_session_list.v1", list)).toEqual([]);
  expect(list).toMatchObject({ sessions: [{ id: `claude:${CLAUDE}`, title: "先看看登录页" }] });
  expect(await o.phone().ask("agent-sessions/claude%3Anope")).toBeUndefined();
  expect(await o.phone().ask("别的")).toBeUndefined();
});

test("回一句：原话送进那个会话，卡收起来，做完马上告诉他；同一句只送一次", async () => {
  const calls: string[][] = [];
  const o = await stopped(undefined, async (request, reply) => { calls.push([request, reply]); return false; });
  clock = START + 4 * MIN;
  expect((await o.cards()).length).toBe(1);
  const first = await o.say("  再大一点\n用深蓝  ", "phone-0001");
  expect((await o.say("  再大一点\n用深蓝  ", "phone-0001")).message_id).toBe(first.message_id);
  await expect(o.say("换一句", "phone-0001")).rejects.toThrow();
  expect(await o.cards()).toEqual([]);
  expect(o.mouth.sent.map(one => [one.agent, one.session_id, one.text, one.cwd])).toEqual([["claude", CLAUDE, "再大一点\n用深蓝", join(o.home, "网站")]]);
  await expect(o.say("再来一句")).rejects.toThrow("上一句");
  expect((await o.session()).messages).toMatchObject([{ message_id: first.message_id, client_message_id: "phone-0001", status: "running" }]);
  o.claude([[START + 1000, "把按钮改成蓝色", "改好了"], [clock + 500, "再大一点\n用深蓝", "加大了，换成深蓝"]]);
  clock += 5000;
  o.mouth.now = { status: "completed", text: "加大了，换成深蓝" };
  const [card] = await o.cards();
  expect(card).toMatchObject({ id: `agent_session:claude:${CLAUDE}`, label: "Claude · 跑完了", body: "加大了，换成深蓝", updated_at: iso(clock) });
  expect(o.page().view()).toMatchObject({ sessionMarks: [[`claude:${CLAUDE}`, clock]] });
  o.hook("claude", CLAUDE, "网站", clock - 4500, clock + 200);
  await o.beat();
  expect(calls).toEqual([["把按钮改成蓝色", "改好了，按钮现在是蓝色。"], ["再大一点\n用深蓝", "加大了，换成深蓝"]]);
  expect(o.page().view()).toMatchObject({ sessionMarks: [[`claude:${CLAUDE}`, clock]] });
  const got = await o.session();
  // 这句话已经在对话里了，页面上不能出现两遍。
  expect([got.turns.at(-1)!.message_id, got.messages![0].turn_seq, got.messages![0].text]).toEqual([first.message_id, got.turns.at(-1)!.seq, undefined]);
  await o.press(card, "approve");
  expect(await o.cards()).toEqual([]);
});

test("同样的话说两遍，各认各的那一轮", async () => {
  const o = await stopped();
  clock = START + 4 * MIN;
  await o.beat();
  const ids: string[] = [], turns: Array<[number, string, string?]> = [[START + 1000, "把按钮改成蓝色", "改好了"]];
  for (const answer of ["第一步好了", "第二步好了"]) {
    o.mouth.now = { status: "running" };
    ids.push((await o.say("继续", `phone-000${ids.length}`)).message_id);
    await o.beat();
    turns.push([clock, "继续", answer]);
    o.claude(turns);
    o.mouth.now = { status: "completed", text: answer };
    await o.beat();
    clock += 1000;
  }
  expect((await o.session()).turns.map(turn => turn.message_id)).toEqual([undefined, ...ids]);
});

test("它正忙就等它停下再送；等太久、电脑上占着，说没送到和为什么，不换路子", async () => {
  const o = await stopped();
  await o.beat();
  o.mouth.can = { can_reply: true, busy: true };
  expect((await o.say("好了叫我")).status).toBe("sending");
  await o.beat(6);
  expect(o.mouth.sent).toEqual([]);
  o.mouth.can = { can_reply: true, busy: false };
  await o.beat(6);
  expect(o.mouth.sent.length).toBe(1);
  o.mouth.now = { status: "completed", text: "好" };
  await o.beat();

  o.mouth.can = { can_reply: true, busy: true };
  await o.say("再等等");
  await o.beat();
  clock += 11 * MIN;
  await o.beat(6);
  const card = (await o.cards())[0];
  expect([card.label, card.tone, o.mouth.sent.length]).toEqual(["Claude · 没送到", "problem", 1]);
  expect(card.kind).toBe("delivered");
  expect(o.page().view()).toMatchObject({ sessionMarks: [[`claude:${CLAUDE}`, clock]] });
  expect(card.body).toContain("再等等");

  o.mouth.can = { can_reply: false, held_by: "terminal", reason: "终端里开着" };
  expect(await o.say("那现在呢")).toMatchObject({ status: "failed", reason: "终端里开着" });
  await expect(o.say("/clear")).rejects.toThrow("命令");
  expect(o.mouth.sent.length).toBe(1);
});

test("主人自己那个窗口正在干活时，Claude 也算忙；他按 Esc 打断过的不算", async () => {
  const o = await stopped();
  o.claude([[START + 1000, "把按钮改成蓝色", "改好了"], [START + 5 * MIN, "接着做"]]);
  o.hook("claude", CLAUDE, "网站", START + 5 * MIN, START + MIN);
  clock = Date.now(); // 文件刚写过
  o.hook("claude", CLAUDE, "网站", clock - 1000, clock - MIN);
  await o.beat();
  expect((await o.session()).continuation).toMatchObject({ can_reply: true, busy: true });
  o.claude([[clock - 1000, "接着做"], [clock, "[Request interrupted by user]"]]);
  expect((await o.session()).continuation).toMatchObject({ can_reply: true, busy: false });
});

test("送的时候断了：不重发，去问那台收到没有；没收到就说没送到；玄武重启后接着看结果", async () => {
  const o = await stopped();
  clock = START + 4 * MIN;
  await o.beat();
  o.mouth.fail = true;
  o.mouth.now = null;
  await o.say("修一下");
  await o.beat(12);
  expect(o.mouth.sent.length).toBe(1);
  expect((await o.cards())[0].label).toBe("Claude · 没送到");

  o.mouth.fail = false;
  o.mouth.now = { status: "running" };
  await o.say("再修一下");
  await o.beat();
  o.restart();
  o.mouth.now = { status: "completed", text: "修好了" };
  expect((await o.cards())[0]).toMatchObject({ label: "Claude · 跑完了", body: "修好了" });
  expect(o.mouth.sent.length).toBe(2);

  o.mouth.can = { can_reply: true, busy: true };
  await o.say("还没送出去的");
  await o.beat();
  o.restart();
  o.mouth.can = { can_reply: true, busy: false };
  expect((await o.cards())[0].label).toBe("Claude · 没送到");
  expect(o.mouth.sent.length).toBe(2);
});

test("要批准的弹成加急卡，选项是它自己给的；点了才放行，点拒绝就是拒绝；只能在电脑上点的说清楚", async () => {
  const checked: string[] = [];
  const o = await stopped(undefined, async request => { checked.push(request); return new Promise<boolean>(() => {}); });
  await o.beat();
  await o.say("推上去");
  await o.beat();
  o.mouth.now = { status: "waiting_approval", approval: { id: "ap1", tool: "Bash", detail: "git push", options: [{ id: "once", kind: "allow_once" }, { id: "all", kind: "allow_always", rule: "git push:*" }, { id: "deny", kind: "deny" }], expires_at: iso(clock + 5 * MIN) } };
  let [card] = await o.cards();
  expect(card).toMatchObject({ kind: "decide", intent: "session_approval", body: "git push", default_choice: "once", choices: [{ id: "once" }, { id: "all", detail: "git push:*", risk: "high" }], expires_at: iso(clock + 5 * MIN), secondary: [{ decision: "reject" }] });
  expect(o.page().view()).toMatchObject({ sessionMarks: [[`claude:${CLAUDE}`, clock]] });
  await expect(o.press(card, "approve", "没有的")).rejects.toThrow();
  await o.press(card, "approve", "all");
  expect(o.mouth.answered).toMatchObject([{ approval_id: "ap1", option: "all" }]);
  expect(await o.cards()).toEqual([]);

  o.mouth.now = { status: "waiting_approval", approval: { id: "ap2", tool: "Bash", detail: "rm x", options: [{ id: "once", kind: "allow_once" }, { id: "deny", kind: "deny" }] } };
  [card] = await o.cards();
  await o.press(card, "reject");
  expect(o.mouth.answered[1]).toMatchObject({ approval_id: "ap2", option: "deny" });

  o.mouth.now = { status: "waiting_approval", reason: "在它自己的终端里等着" };
  [card] = await o.cards();
  expect([card.label, card.choices, card.intent]).toEqual(["Claude · 在等你批准", undefined, undefined]);
  expect(card.body).toContain("终端");
  expect(checked).toEqual(["把按钮改成蓝色"]);
});

test("网页上也能看自己的会话：一份名单、点开一个看每轮说了什么；只能看，不能从网页往里说话", async () => {
  const o = await stopped();
  await o.beat();
  const page = o.page();
  const list = await page.show!("") as AppAgentSessionList;
  expect(list.sessions[0]).toMatchObject({ id: `claude:${CLAUDE}`, agent: "claude", open: true });
  const one = await page.show!(`claude:${CLAUDE}`) as AppAgentSession;
  expect(one.turns.at(-1)).toMatchObject({ user: "把按钮改成蓝色", assistant: "改好了，按钮现在是蓝色。" });
  expect(one.resume_command).toContain(CLAUDE);
  await expect((async () => await page.show!("claude:没有这个"))()).rejects.toThrow("没有这个会话");
  await expect((async () => await page.press({ act: "say", text: "推上去" }))()).rejects.toThrow();
  expect(o.mouth.sent).toEqual([]);
  // 推送只带标记，名单和正文仍然点开才拿。
  expect(page.view()).toEqual({ asking: 0, takeoverHints: [], sessionMarks: [[`claude:${CLAUDE}`, START + MIN]] });
});

test("主动打开会话列表要等本次刷新，不把上次空名单继续给网页和手机", async () => {
  const o = await stopped();
  const web = await o.page().show!("") as AppAgentSessionList;
  expect(web.sessions.map(one => one.id)).toContain(`claude:${CLAUDE}`);
  o.unplug(true);
  const phone = await o.phone().ask("agent-sessions");
  expect((phone?.value as AppAgentSessionList).sessions).toEqual([]);
});

test("自己开的 agy 停下来也有卡片，接着用的命令是对的；还在干活时先不送，停下来原话送进去", async () => {
  const AGY = "0113cde1-569c-4e3f-8cad-965bbe7ce253", key = `antigravity:${AGY}`;
  const o = await open(), dir = join(o.home, `.gemini/antigravity-cli/brain/${AGY}/.system_generated/logs`);
  mkdirSync(dir, { recursive: true });
  const row = (type: string, content: string) => ({ source: type === "USER_INPUT" ? "USER_EXPLICIT" : "MODEL", type, status: "DONE", created_at: iso(clock), content });
  writeFileSync(join(dir, "transcript_full.jsonl"), [row("USER_INPUT", "<USER_REQUEST>\n查白屏\n</USER_REQUEST>"), row("PLANNER_RESPONSE", "改好了，要我提交吗？")].map(one => `${JSON.stringify(one)}\n`).join(""));
  clock += MIN;
  o.hook("antigravity", AGY, "网站", clock);
  await o.beat();
  expect((await o.say("先别提交", undefined, key)).status).toBe("sending");
  await o.beat();
  expect(o.mouth.sent).toEqual([]);
  o.hook("antigravity", AGY, "网站", clock, clock + 1000);
  for (let i = 0; i < 50 && !o.mouth.sent.length; i++) await o.beat(1);
  expect(o.mouth.sent).toMatchObject([{ agent: "antigravity", session_id: AGY, text: "先别提交" }]);
  o.mouth.now = { status: "completed", text: "好" };
  const session = await o.session(key);
  expect(session).toMatchObject({ agent: "antigravity", project: "网站", title: "查白屏", resume_command: `agy --resume ${AGY}` });
  expect(session.turns[0]).toMatchObject({ user: "查白屏", assistant: "改好了，要我提交吗？" });
});

test("新一轮的 hook 先到时不拿旧答复分拣，等长转录补齐后才判，发下一句不另存上一轮要求", async () => {
  const calls: string[][] = [];
  const o = await open(undefined, undefined, "local", undefined, async (request, reply) => { calls.push([request, reply]); return true; });
  const hook = (min: number) => o.hook("claude", CLAUDE, "网站", START + min * MIN, START + (min + 1) * MIN);
  o.claude([[START + MIN, "第一轮信息", "第一个答复"]]);
  hook(1);
  clock += 5 * MIN;
  await o.beat();
  hook(5);
  clock += 5 * MIN;
  expect(await o.cards()).toEqual([]);
  expect(calls).toEqual([["第一轮信息", "第一个答复"]]);
  o.claude([[START + 5 * MIN, "第二轮信息", "第二个答复"]]);
  await o.beat();
  expect(calls).toEqual([["第一轮信息", "第一个答复"], ["第二轮信息", "第二个答复"]]);
  await o.say("接着做");
  const saved = await Bun.file(join(root, "plugin/book.json")).text();
  expect(saved).not.toContain("第二轮信息");
});

test("原始答复中的长 Cookie 和链接在截尾前隐去，不让半截凭据进入帮手", async () => {
  const inputs: string[] = [];
  const reply = "Cookie: session=" + "a".repeat(5000) + "; csrf=private_fixture\n检查结束";
  const o = await stopped(reply, async (_request, text) => { inputs.push(text); return false; });
  clock = START + 4 * MIN;
  await o.beat();
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).not.toContain("private_fixture");
  expect(inputs[0]).toContain("检查结束");
});
