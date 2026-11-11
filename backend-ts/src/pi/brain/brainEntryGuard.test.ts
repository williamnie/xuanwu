import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// R1：仓库里直接调模型只能经 pi/brain/brainModel.ts（Pi 会话走 createPiRuntimeSession，不在此列）。
const ALLOWED = new Set(["pi/brain/brainModel.ts"]);
const TEST_FILE = /(\.test\.ts|\.cases[^/]*\.ts|[Tt]est[Ff]ixtures?\.ts)$/;

test("completeSimple 只在统一入口里调用", () => {
  const root = new URL("../../", import.meta.url);
  const offenders = readdirSync(root, { recursive: true })
    .filter((file): file is string => typeof file === "string" && file.endsWith(".ts") && !TEST_FILE.test(file))
    .filter((file) => !ALLOWED.has(file) && readFileSync(new URL(file, root), "utf8").includes("completeSimple("));
  expect(offenders).toEqual([]);
});
