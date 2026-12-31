import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage as say, fauxToolCall as call } from "@earendil-works/pi-ai";
import { RealClock } from "../clock.ts";
import { Core } from "../core.ts";
import { fauxBrain } from "../exam/faux.ts";
import { canIsolate, shellPackage } from "./shell.ts";

/** 隔离环境的考题：没有密钥、不能联网、只能写自己的目录，叫停就全部退出。真终端放开以后，它是想试跑来路不明的脚本时的一个选项。 */
const root = mkdtempSync(join(tmpdir(), "xuanwu-shell-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const isolated = await canIsolate();
const boxed = test.skipIf(!isolated);
const work = join(root, "work");
const run = async (command: string, signal?: AbortSignal, limits?: { seconds?: number; memoryMb?: number }) =>
  (await (await shellPackage({ work, limits })).actions[0].run({ command, isolated: true }, "", signal)).text ?? "";
/** 真机器上还有没有这个命令在跑。 */
const alive = (mark: string) => Bun.spawnSync(["pgrep", "-f", mark]).stdout.toString().trim().split("\n").filter(Boolean).length;

boxed("跑得了命令，说得出成没成，文件下次还在", async () => {
  expect(await run("echo 你好 > a.txt; python3 -c 'print(6*7)'")).toContain("42");
  expect(await run("cat a.txt")).toContain("你好");
  expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("你好\n");
  expect(await run("echo 坏了 >&2; exit 3")).toMatch(/坏了[\s\S]*3|3[\s\S]*坏了/);
});

boxed("看不到主人的文件和密钥，程序自己的环境变量也看不到", async () => {
  process.env.XUANWU_SHELL_TEST_SECRET = "不该看到的";
  writeFileSync(join(root, "outside.txt"), "外面的文件");
  try {
    const text = await run(`cat ${join(root, "outside.txt")} ../outside.txt; ls ${homedir()} /home /etc /run /root; env; cat /proc/*/environ | tr '\\0' '\\n'; ps auxe`);
    for (const secret of ["不该看到的", "外面的文件", "XUANWU_", ".codex", ".ssh"]) expect(text).not.toContain(secret);
  } finally { delete process.env.XUANWU_SHELL_TEST_SECRET; }
});

boxed("不能联网，本机的服务也连不上", async () => {
  let hits = 0;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => { hits++; return new Response("进来了"); } });
  try {
    const text = await run(`curl -s -m 2 http://127.0.0.1:${server.port}/ || echo 本机不通; curl -s -m 2 https://1.1.1.1/ || echo 外网不通`);
    expect(text).toContain("本机不通");
    expect(text).toContain("外网不通");
    expect(hits).toBe(0);
  } finally { void server.stop(true); }
});

boxed("只能写自己的目录，软链接也带不出去", async () => {
  await run(`ln -s ${root} out; echo x > out/escaped.txt; echo x > ../escaped.txt; echo x > /usr/escaped.txt; echo x > ${root}/escaped.txt`);
  expect(existsSync(join(root, "escaped.txt"))).toBe(false);
  expect(existsSync("/usr/escaped.txt")).toBe(false);
  expect(await run("unshare -U true && echo 又开了一层 || echo 开不了")).toContain("开不了");
});

boxed("叫停就全部退出，躲到后台的也算", async () => {
  const cut = new AbortController();
  const going = run("setsid nohup sleep 98761 >/dev/null 2>&1 & (sleep 98761 &) ; sleep 98761", cut.signal);
  await Bun.sleep(500);
  expect(alive("sleep 98761")).toBeGreaterThan(0);
  const at = Date.now();
  cut.abort();
  expect(await going).toContain("停");
  expect(Date.now() - at).toBeLessThan(1000);
  expect(alive("sleep 98761")).toBe(0);
});

boxed("到时间就停；命令跑完，留在后台的也一起收掉", async () => {
  const at = Date.now();
  expect(await run("echo 先写一点; sleep 98762", undefined, { seconds: 1 })).toMatch(/先写一点[\s\S]*时间/);
  expect(Date.now() - at).toBeLessThan(3000);
  expect(await run("setsid nohup sleep 98763 >/dev/null 2>&1 & echo 好了")).toContain("好了");
  await Bun.sleep(100);
  expect(alive("sleep 9876[23]")).toBe(0);
});

boxed("吃内存、狂开进程、刷屏都有上限", async () => {
  expect(await run("python3 -c 'x=bytearray(400*1024*1024); print(\"占到了\")'", undefined, { memoryMb: 128 })).not.toContain("占到了");
  expect(await run("for i in $(seq 2000); do sleep 5 & done; echo 全开了", undefined, { seconds: 3 })).toMatch(/fork|时间/);
  const text = await run("echo 开头; yes 刷屏 | head -c 30000000; echo 结尾");
  expect(text.length).toBeLessThan(12_000);
  expect(text).toContain("开头");
  expect(text).toContain("结尾");
});

boxed("吃超了只杀吃内存的那个，后面的照跑；不能让主人的桌面以为整台电脑内存不够", async () => {
  const text = await run("python3 -c 'x=bytearray(400*1024*1024); print(len(x))'; echo 退出码 $?; sleep 0.5; echo 后面的还在", undefined, { memoryMb: 128 });
  expect(text).not.toContain("419430400");
  expect(text).toContain("退出码 137");
  expect(text).toContain("后面的还在");
});

boxed("里面看到的路径就是主人电脑上的路径，报给主人的地址打得开", async () => {
  const path = (await run("echo 给你 > 结果.txt; realpath 结果.txt")).split("\n")[0];
  expect(readFileSync(path, "utf8")).toBe("给你\n");
});

test("关不住的机器，要隔离就照实说没有，不悄悄改成直接跑", async () => {
  const pack = await shellPackage({ work, isolate: () => Promise.resolve(false) });
  expect(await pack.actions[0].run({ command: "echo 跑了", isolated: true }, "")).toMatchObject({ ok: false, text: expect.stringContaining("没有隔离环境") });
});

boxed("接到主 agent 上：流水里看得到跑了什么，按全停马上退出", async () => {
  const { brain } = await fauxBrain([say([call("run_command", { command: "echo 算好了; sleep 98764", level: "look", what: "echo 算好了", isolated: true })], { stopReason: "toolUse" }), say("好")]);
  const core = new Core({ dir: join(root, "core"), clock: new RealClock(), brain, packages: [await shellPackage({ work })], entrance: { show: () => false, presence: () => "" } });
  try {
    core.ownerSays("算一下", "网页");
    await Bun.sleep(900);
    expect(alive("sleep 98764")).toBeGreaterThan(0);
    await core.pressStop("all");
    await Bun.sleep(300);
    expect(alive("sleep 98764")).toBe(0);
    // 已开始和已完成是两件事。被叫停的只读命令有真实执行流水，不能冒充成功。
    const logs = core.store.all("select turn,status,text from journal where kind='command' order by id");
    expect(logs.map(r => r.status)).toEqual(["start", "end"]);
    expect(logs[0].turn).toBeGreaterThan(0);
    expect(logs[1].turn).toBe(logs[0].turn);
    expect(JSON.parse(logs[0].text).command).toBe("echo 算好了; sleep 98764");
    expect(JSON.parse(logs[1].text)).toMatchObject({ why: "停了", output: "算好了" });
    expect(core.store.all("select text from journal where kind='did'").map(row => row.text).join("\n")).not.toContain("echo 算好了");
  } finally { core.close(); }
});

boxed("跑过的命令整条记下来，不截短，也记跑成没有", async () => {
  const log: any[] = [];
  const command = `echo ${"长".repeat(500)}; exit 3`;
  await (await shellPackage({ work })).actions[0].run({ command, isolated: true }, "", undefined, (kind, status, detail) => { log.push([kind, status, detail]); });
  expect(log[0]).toEqual(["command", "start", { command }]);
  expect(log[1]).toMatchObject(["command", "end", { code: 3 }]);
});
