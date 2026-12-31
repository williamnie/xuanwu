import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Store } from "../db.ts";
import { Book } from "../packages/issues/book.ts";
import { Projects } from "../packages/projects/book.ts";
import { DailyBackup } from "./daily.ts";
import { snapshot } from "./snapshot.ts";

const homes: string[] = [];
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const day = (d: number) => new Date(2026, 10, d, 23, 58).getTime();
const put = (file: string, body: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, body); };
const read = (file: string) => readFileSync(file, "utf8");
const secret = "sk-pretend-only-9237184334567";
function setup() {
  const home = mkdtempSync(join(tmpdir(), "xw-save-"));
  homes.push(home);
  const dir = join(home, "我的 玄武"), root = join(home, ".xuanwu/backups/core");
  const store = new Store(join(dir, "xuanwu.db"));
  store.insert("todos", { title: "交电费", want: "不欠费", by_owner: 1, by_name: "主人", created_at: 1, updated_at: 1 });
  store.insert("memory", { kind: "fact", text: "猫叫小花", source: "主人", at: 1 });
  store.close();
  const restore = (...args: string[]) => {
    const command = Bun.spawnSync([process.execPath, "run", join(import.meta.dir, "restore.ts"), "--dir", dir, ...args],
      { env: { ...process.env, HOME: home } });
    return { code: command.exitCode, text: command.stdout.toString() + command.stderr.toString() };
  };
  return { home, dir, root, restore };
}
function check(path: string, sql: string) {
  const db = new Database(path, { readonly: true });
  try {
    expect(db.query("pragma integrity_check").values()).toEqual([["ok"]]);
    return db.query(sql).values();
  } finally { db.close(); }
}

test("另一个进程持续提交，快照包含 WAL 里的记录，能单独打开且事务完整", async () => {
  const data = setup(), file = join(data.dir, "xuanwu.db");
  const store = new Store(file);
  store.run("create table pairs(n integer, body text)");
  store.run("with recursive n(i) as (select 1 union all select i+1 from n where i<3000) insert into pairs select 0, zeroblob(2048) from n");
  const writer = Bun.spawn([process.execPath, "-e", `
    import { Database } from "bun:sqlite";
    const db = new Database(process.env.DB);
    const put = db.prepare("insert into pairs values(?, '刚写的')");
    for(let i = 1; i < 10000; i++) {
      db.transaction(() => { put.run(i); put.run(i); })();
      await Bun.sleep(1);
    }
  `], { env: { ...process.env, DB: file } });
  const count = () => store.get("select max(n) n from pairs")!.n;
  try {
    for (let i = 0; i < 150 && !count(); i++) await Bun.sleep(10);
    const before = count();
    expect(before).toBeGreaterThan(0);
    const copy = snapshot(data, day(1));
    expect(count()).toBeGreaterThan(before);
    expect(readdirSync(copy).some(name => /-(wal|shm)$/.test(name))).toBe(false);
    const [[n, rows]] = check(join(copy, "xuanwu.db"), "select max(n), count(*) from pairs where n>0");
    expect(n).toBeGreaterThanOrEqual(before);
    expect(rows).toBe(Number(n) * 2);
  } finally { writer.kill(); await writer.exited; store.close(); }
}, 15000);

test("备好后四个库都坏了，命令能找回待办、记忆、issue、项目、钉钉、设置、技能和附件，坏目录也留着", () => {
  const data = setup(), { dir, home, restore } = data;
  const projects = new Projects(join(dir, "plugins/projects"), { now: Date.now, here: "本机", reserved: () => [] });
  projects.report("本机", home, [{ path: join(home, "小店"), remote: null, usedAt: 1 }], []);
  projects.close();
  const issues = new Book(join(dir, "plugins/issues"), Date.now, () => home);
  issues.create([{ title: "记账", body: "验收能查到", project: "~/小店" }], { by: "主人", machine: "本机" });
  const chat = join(dir, "chats/dingtalk.db");
  mkdirSync(dirname(chat));
  const db = new Database(chat, { create: true });
  db.run("create table messages(body text); insert into messages values ('收到了')");
  db.close();
  const settings = { plugins: { issues: { on: true } }, models: { main: { model: "abc", provider: "openai-codex" } },
    parallel: { 本机: 3 }, files: { block: ["~/私事"], allow: [] }, search: { provider: "brave" } };
  put(join(dir, "settings.json"), JSON.stringify(settings));
  const skill = "skills-kept/shop/run.sh", file = "uploads/" + crypto.randomUUID() + "/file/账单.txt";
  put(join(dir, skill), "#!/bin/sh\necho done"); chmodSync(join(dir, skill), 0o755);
  put(join(dir, "skills-kept/shop/SKILL.md"), "记账");
  put(join(dir, file), "三块钱");
  snapshot(data, day(1));
  // 删掉这个临时目录，再放一套打不开的同名库。
  rmSync(dir, { recursive: true });
  for (const name of ["xuanwu.db", "plugins/issues/issues.db", "plugins/projects/projects.db", "chats/dingtalk.db"]) put(join(dir, name), "坏了");
  const result = restore();
  expect(result.code).toBe(0);
  expect(result.text).toMatch(/重新.*登录/);
  expect(result.text).toContain("密钥");
  expect(result.text).toContain("配对");
  const old = readdirSync(home).find(name => name.startsWith(basename(dir) + "."))!;
  expect(result.text).toContain(old);
  expect(read(join(home, old, "xuanwu.db"))).toBe("坏了");
  expect(check(join(dir, "xuanwu.db"), "select title,text from todos,memory")).toEqual([["交电费", "猫叫小花"]]);
  expect(check(join(dir, "plugins/issues/issues.db"), "select title from issues")).toEqual([["记账"]]);
  expect(check(join(dir, "plugins/projects/projects.db"), "select name from projects")).toEqual([["小店"]]);
  expect(check(chat, "select body from messages")).toEqual([["收到了"]]);
  expect(JSON.parse(read(join(dir, "settings.json")))).toEqual(settings);
  expect(statSync(join(dir, skill)).mode & 0o777).toBe(0o700);
  expect(read(join(dir, file))).toBe("三块钱");
});

test("备份只给本人读，密钥、模型登录、会话、工具过程、链接和夹在设置里的凭据都不进", () => {
  const data = setup(), { dir } = data;
  const omit = ["devices.json", "browsers.json", "web-code.json", "nodes.json", "models.json", "mcp.json", "mcp-state.json", "mcp-keys.json",
    "chatgpt/auth.json", "chatgpt/api-keys.json", "plugins/remote/book.json", "remote/talk", "sessions/log", "agents/J1/talk/file",
    "pi/auth.json", "code/a", "work/b", "backup/c", "skills/shop/tmp", "skills-kept/shop/.env", "skills-old/shop/key", "unknown"];
  for (const name of omit) put(join(dir, name), JSON.stringify({ apiKey: secret }));
  symlinkSync(join(dir, "chatgpt"), join(dir, "skills-kept/shop/link"));
  put(join(dir, "settings.json"), JSON.stringify({ apiKey: secret, models: { helper: { model: "lite", provider: "key:custom", apiKey: secret } },
    code: { prefer: "claude", claude: { args: ["--token", secret] } }, chats: { dingtalk: { set: { DWS_SELF_ID: "我", DWS_SECRET: secret } } },
    search: { provider: "brave", endpoint: "https://example.com/?key=" + secret } }));
  const hidden = "fake-service-credential-98765";
  put(join(dir, "mcp-keys.json"), JSON.stringify({ service: { keys: { CUSTOM: hidden } } }));
  const store = new Store(join(dir, "xuanwu.db"));
  store.insert("memory", { kind: "fact", text: "正文里也有" + hidden, source: "主人", at: 2 });
  store.insert("journal", { kind: "call", at: 3, status: "mcp_add", text: JSON.stringify({ env: { CUSTOM: secret } }) });
  store.insert("grants", { kind: "once", action: "mcp_add", state: "done", args: JSON.stringify({ headers: { custom: secret } }), print: "mcp_add " + secret, created_at: 1, updated_at: 1 });
  store.close();
  const copy = snapshot(data, day(1));
  for (const part of ["", ...readdirSync(copy, { recursive: true, encoding: "utf8" })]) {
    const path = join(copy, part), info = statSync(path);
    expect(info.mode & 0o077).toBe(0);
    if (info.isFile()) {
      expect(readFileSync(path).includes(secret)).toBe(false);
      expect(readFileSync(path).includes(hidden)).toBe(false);
    }
  }
  for (const path of omit) expect(existsSync(join(copy, path))).toBe(false);
  expect(JSON.parse(read(join(copy, "settings.json")))).toMatchObject({ models: { helper: { model: "lite" } }, code: { prefer: "claude" } });
  expect(check(join(dir, "xuanwu.db"), "select text from journal")[0][0]).toContain(secret);
  expect(read(join(dir, "settings.json"))).toContain(secret);
  expect(data.restore().code).toBe(0);
  const restored = new Store(join(dir, "xuanwu.db"));
  try {
    expect(restored.get("select text from memory where id=2")!.text).toContain("正文里也有");
    expect(() => restored.run("update journal set text=''")).toThrow("流水只增不改");
  } finally { restored.close(); }
});

test("技能里只是提到 token、写了占位的照样备；真带着密钥的不备，但要说出是哪个", async () => {
  const data = setup(), { dir } = data;
  put(join(dir, "mcp.json"), JSON.stringify({ servers: { a: { headers: { "Content-Type": "application/json", "X-Api-Key": "real-looking-key-9981" } } } }));
  const fine = {
    "skills-kept/a/run.mjs": 'fetch(url, { headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" } });\nconst token = read(name).trim();',
    "skills-kept/a/SKILL.md": "qpdf --password=mypassword --decrypt a.pdf b.pdf\n先设好 API_KEY=$MY_KEY",
    "skills-kept/a/b.py": 'TOKEN_RE = re.compile(r"[A-Za-z0-9._~+/=-]{8,8192}")\ntoken = f.read(8200).strip()\nif (token === "{") go()',
  };
  const bad = {
    "skills-kept/b/a.sh": "export SERVICE_TOKEN=a8f3k29dk20fj3k5",
    "skills-kept/b/b.md": 'const password = "hunter2-hunter2"',
    "skills-kept/b/c.txt": "AKIA" + "ABCDEFGHIJ234567",
    "uploads/d.txt": "用 real-looking-key-9981 登录",
  };
  for (const [path, text] of Object.entries({ ...fine, ...bad })) put(join(dir, path), text);
  const daily = new DailyBackup({ home: data.home, dir }, () => {});
  await daily.check(day(1));
  const [copy] = readdirSync(data.root).map(name => join(data.root, name));
  for (const [path, text] of Object.entries(fine)) expect(read(join(copy, path))).toBe(text);
  for (const path of Object.keys(bad)) expect(existsSync(join(copy, path))).toBe(false);
  expect(daily.status.skipped?.toSorted()).toEqual(Object.keys(bad).toSorted());
  // 当天重开不再备，也还说得出来；恢复时再提醒一次。
  const again = new DailyBackup({ home: data.home, dir }, () => {});
  await again.check(day(1));
  expect(again.status.skipped).toHaveLength(4);
  const restored = data.restore();
  expect(restored.code).toBe(0);
  expect(restored.text).toContain("skills-kept/b/a.sh");
});

test("正在运行、备份库损坏或非库文件被改过都拒绝恢复，不动原目录", () => {
  const data = setup(), { dir, restore } = data;
  put(join(dir, "settings.json"), "{}");
  const copy = snapshot(data, day(2)), file = join(dir, "xuanwu.db");
  const store = new Store(file);
  try {
    const result = restore();
    expect(result.code).not.toBe(0);
    expect(result.text).toMatch(/正在|开着|先关/);
  } finally { store.close(); }
  const before = statSync(dir), old = readFileSync(file), names = readdirSync(dir);
  const settings = read(join(copy, "settings.json"));
  put(join(copy, "settings.json"), '{"parallel":{"本机":9}}');
  expect(restore().code).not.toBe(0);
  put(join(copy, "settings.json"), settings);
  put(join(copy, "xuanwu.db"), "坏了");
  expect(restore().code).not.toBe(0);
  expect(statSync(dir).ino).toBe(before.ino);
  expect(statSync(dir).mtimeMs).toBe(before.mtimeMs);
  expect(readdirSync(dir)).toEqual(names);
  expect(readFileSync(file)).toEqual(old);
});

test("第八份只清同一个数据目录的第一份，旧玄武、同名冒牌目录、别的目录和链接都留着", () => {
  const data = setup(), { root, dir } = data;
  const old = join(dirname(root), "legacy/a");
  put(old, "旧的");
  const first = snapshot(data, day(1)), second = snapshot(data, day(2));
  const other = join(data.home, "另一个");
  new Store(join(other, "xuanwu.db")).close();
  const separate = snapshot({ ...data, dir: other }, day(1));
  const foreign = join(root, basename(first).replace("2026-11-01", "2026-10-30"));
  put(join(foreign, "owner.txt"), "留着");
  symlinkSync(dir, join(root, basename(first).replace("2026-11-01", "2026-10-29")));
  for (let d = 3; d <= 8; d++) snapshot(data, day(d));
  expect(existsSync(first)).toBe(false);
  expect(existsSync(second)).toBe(true);
  expect(read(old)).toBe("旧的");
  expect(read(join(foreign, "owner.txt"))).toBe("留着");
  expect(existsSync(separate)).toBe(true);
  expect(readdirSync(root)).toHaveLength(10);
  expect(existsSync(join(dir, "xuanwu.db"))).toBe(true);
});

test("当天重开不再备，关机错过几天就补一份，失败保留上次时间，修好后重试", async () => {
  const { dir, home, root } = setup();
  const start = () => new DailyBackup({ dir, home }, () => {});
  const daily = start();
  await daily.check(day(1));
  expect(daily.status.last).toBe(day(1));
  const again = start();
  await again.check(day(1) + 1000);
  expect(again.status.last).toBe(day(1));
  await again.check(day(4));
  expect(again.status.last).toBe(day(4));
  put(join(dir, "chats/dingtalk.db"), "坏库");
  await again.check(day(5));
  expect(again.status.last).toBe(day(4));
  expect(again.status.error).toContain("钉钉");
  expect(readdirSync(root)).toHaveLength(2);
  rmSync(join(dir, "chats/dingtalk.db"));
  await again.check(day(5) + 3600_000);
  expect(again.status.error).toBeUndefined();
  expect(readdirSync(root)).toHaveLength(3);
}, 15000);

test("整个数据目录被误删也能按日期恢复", () => {
  const data = setup();
  snapshot(data, day(1));
  put(join(data.dir, "settings.json"), "{}");
  snapshot(data, day(2));
  rmSync(data.dir, { recursive: true });
  expect(data.restore("--date", "2026-11-01").code).toBe(0);
  expect(existsSync(join(data.dir, "settings.json"))).toBe(false);
  expect(check(join(data.dir, "xuanwu.db"), "select title from todos")).toEqual([["交电费"]]);
});

test("语言、提醒线、朗读、邮箱和飞书的开关，还有邮件、飞书消息和日报，恢复后都在", () => {
  const data = setup(), { dir } = data;
  const chats = {
    gmail: { on: true, mute: ["广告"], set: { GMAIL_QUERY: "in:inbox", GMAIL_INCLUDE_SENT: true, GMAIL_SELF_ADDRESSES: ["a@example.com"] } },
    "feishu-user": { on: true, set: { FEISHU_KINDS: ["direct"], FEISHU_GROUPS: ["oc_1"], FEISHU_SELF_OPEN_ID: "ou_1", FEISHU_BOT_CHATS: ["oc_2"], FEISHU_SEND_AS_USER: false } },
  };
  const settings = { language: "en", followBrowser: false, dailyUsdAlert: 5, autoSpeak: false, chats };
  put(join(dir, "settings.json"), JSON.stringify({ ...settings, chats: { ...chats, gmail: { ...chats.gmail, handover: "/别处", set: { ...chats.gmail.set, GMAIL_CLIENT_FILE: "/别处", OTHER: secret } } } }));
  const rows = { "chats/gmail.db": "mail", "chats/feishu-user.db": "messages", "plugins/daily/daily.db": "entries" };
  for (const [path, table] of Object.entries(rows)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    const db = new Database(join(dir, path), { create: true });
    db.run(`create table ${table}(body text); insert into ${table} values ('${table} 还在'); create table meta(key text, value text); insert into meta values ('cursor', '42')`);
    db.close();
  }
  snapshot(data, day(1));
  rmSync(dir, { recursive: true });
  const result = data.restore();
  expect(result.code).toBe(0);
  expect(result.text).toContain("Gmail");
  expect(result.text).toContain("飞书");
  expect(JSON.parse(read(join(dir, "settings.json")))).toEqual(settings);
  for (const [path, table] of Object.entries(rows)) expect(check(join(dir, path), `select body, value from ${table}, meta`)).toEqual([[`${table} 还在`, "42"]]);
});

test("时区和状态页的登记跟着备份走；带登录信息或参数的地址不带，恢复时说一声", () => {
  const data = setup(), { dir } = data;
  const good = { id: "shop", label: "商城", url: "https://status.example.com/shop.json", objectKey: "shop", targetVersion: "1.2.3" };
  put(join(dir, "settings.json"), JSON.stringify({ timeZone: "Asia/Shanghai", statusWatch: [{ ...good, extra: "不认识的" },
    { ...good, id: "query", url: "https://status.example.com/a.json?key=abc" }, { ...good, id: "login", url: "https://me:pw@status.example.com/b.json" }] }));
  snapshot(data, day(1));
  rmSync(dir, { recursive: true });
  const { code, text } = data.restore();
  expect(code).toBe(0);
  expect(JSON.parse(read(join(dir, "settings.json")))).toEqual({ timeZone: "Asia/Shanghai", statusWatch: [good] });
  expect(text).toContain("状态页 query");
  expect(text).toContain("状态页 login");
  expect(text).not.toMatch(/key=abc|me:pw/);
});

test("时区写坏了就不带，别的设置照样备", () => {
  const data = setup(), { dir } = data;
  put(join(dir, "settings.json"), JSON.stringify({ language: "zh", timeZone: "没有/这里" }));
  snapshot(data, day(1));
  rmSync(dir, { recursive: true });
  expect(data.restore().code).toBe(0);
  expect(JSON.parse(read(join(dir, "settings.json")))).toEqual({ language: "zh" });
});

test("R55 切换账号后各自的来源库和当前绑定随备份走，旧快照不能抹掉另一个账号的回执", () => {
  const data = setup(), { dir } = data;
  const settings = { chats: { dingtalk: { on: true, accountKey: "corp/person", set: {} } } };
  put(join(dir, "settings.json"), JSON.stringify(settings));
  const channel = (scope: string) => join(dir, "chats", scope.repeat(64), "dingtalk.db");
  const seed = (scope: string) => {
    const dbFile = channel(scope);
    mkdirSync(dirname(dbFile), { recursive: true });
    const db = new Database(dbFile, { create: true });
    try {
      db.run("create table messages(body text); create table meta(key text,value text)");
      db.query("insert into meta values ('cursor',?)").run(scope);
    } finally { db.close(); }
  };
  seed("a");
  const path = snapshot(data, day(1));
  expect(existsSync(join(path, "chats", "a".repeat(64), "dingtalk.db"))).toBe(true);
  seed("b");
  expect(data.restore().code).not.toBe(0);
  expect(check(channel("b"), "select value from meta")).toEqual([["b"]]);
  snapshot(data, day(2));
  rmSync(dir, { recursive: true });
  expect(data.restore().code).toBe(0);
  expect(JSON.parse(read(join(dir, "settings.json")))).toEqual(settings);
  for (const scope of ["a", "b"]) expect(check(channel(scope), "select value from meta")).toEqual([[scope]]);
});
