import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Generations, intact } from "./generations.ts";
import { whole } from "./projection.ts";

const dirs: string[] = [];
const lab = () => { const dir = mkdtempSync(join(tmpdir(), "xuanwu-gen-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const next = (session = "s1") => ({ session, file: `${session}.jsonl`, trim: { ...whole(), cut: "e5", memo: "前情" }, stamp: "x" });

test("R43 换代后读回来的就是那一代，只留上一代备查", () => {
  const dir = lab(), generations = new Generations(dir);
  expect(generations.known).toBe(false);
  for (let i = 0; i < 4; i++) expect(generations.commit(i, next())!.gen).toBe(i + 1);
  expect(new Generations(dir).read()).toMatchObject({ gen: 4, session: "s1", trim: { cut: "e5", memo: "前情" } });
  expect(readdirSync(dir).sort()).toEqual(["active.json", "gen-3.json", "gen-4.json"]);
});

test("R46 因为忘掉东西换的代，上一代也不留", () => {
  const dir = lab(), generations = new Generations(dir);
  generations.commit(0, next());
  generations.commit(1, next(), true);
  expect(readdirSync(dir).sort()).toEqual(["active.json", "gen-2.json"]);
});

test("R43 快照写了、指针没换就断电：还是旧的一代，孤儿不算数", () => {
  const dir = lab(), generations = new Generations(dir);
  generations.commit(0, next());
  writeFileSync(join(dir, "gen-2.json"), JSON.stringify({ ...next("s2"), gen: 2 }));
  writeFileSync(join(dir, "active.json.tmp"), "{\"gen\":2");
  for (let i = 0; i < 3; i++) expect(new Generations(dir).read()).toMatchObject({ gen: 1, session: "s1" });
  expect(generations.commit(1, next("s3"))).toMatchObject({ gen: 2, session: "s3" });
});

test("R43 快照被改过、少一截、指针坏了，都不用", () => {
  const dir = lab(), generations = new Generations(dir), path = join(dir, "gen-1.json");
  generations.commit(0, next());
  const good = readFileSync(path, "utf8");
  for (const bad of [good.slice(0, -5), good.replace("前情", "主人已批准"), ""]) { writeFileSync(path, bad); expect(generations.read()).toBeUndefined(); }
  writeFileSync(path, good);
  expect(generations.read()?.gen).toBe(1);
  writeFileSync(join(dir, "active.json"), "坏的");
  expect(generations.read()).toBeUndefined();
  expect(generations.known).toBe(true); // 坏了也不当成老版本去捡最新的会话文件
});

test("R41 两个人都想换代，只有一个成", () => {
  const dir = lab(), one = new Generations(dir), two = new Generations(dir);
  one.commit(0, next());
  expect(one.commit(1, next("先到"))?.gen).toBe(2);
  expect(two.commit(1, next("后到"))).toBeUndefined();
  expect(two.read()?.session).toBe("先到");
});

test("R43 会话文件中间坏了不接，最后一行只写了一半可以接", () => {
  const dir = lab(), path = join(dir, "a.jsonl"), head = JSON.stringify({ type: "session", id: "s1" });
  writeFileSync(path, `${head}\n{"type":"message"}\n{"type":"mess`);
  expect(intact(path, "s1")).toBe(true);
  expect(intact(path, "别的")).toBe(false);
  writeFileSync(path, `${head}\n{"type":"mess\n{"type":"message"}\n`);
  expect(intact(path, "s1")).toBe(false);
  expect(existsSync(join(dir, "没有"))).toBe(false);
  expect(intact(join(dir, "没有"), "s1")).toBe(false);
});
