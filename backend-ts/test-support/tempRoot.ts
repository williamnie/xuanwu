/**
 * bun test 预加载：整轮测试的临时文件都收进一个专属 TMPDIR，跑完整个删掉。
 *
 * 为什么需要：fixture 模块（*TestFixtures.ts / *.testFixture.ts）在模块顶层注册 afterEach 清理。
 * bun test 多个文件共用模块缓存，fixture 只在第一个导入它的测试文件里求值一次，
 * 之后的测试文件里这个 afterEach 不再执行，mkdtemp 出来的目录就留在 /tmp。
 * /tmp 是 tmpfs 时这些目录直接吃内存并被挤进 swap（曾累积 1200+ 个、约 4 GiB）。
 */
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "xuanwu-bun-test-"));
process.env.TMPDIR = root;

const cleanup = () => rmSync(root, { force: true, recursive: true });
afterAll(cleanup);
process.once("exit", cleanup);
