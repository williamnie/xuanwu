import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// 2026-11-30 用户同意把预算从 300 行放宽到 600 行：按函数名机械切出的碎片文件合回按职责划分的模块。
// 不再为个别文件开例外；超出时按职责拆，不按函数名切。
const LINE_BUDGET = 600;

test("backend modules stay within their line budget", () => {
  const root = new URL("./", import.meta.url);
  const oversized = readdirSync(root, { recursive: true })
    .filter((file): file is string => typeof file === "string" && /\.(?:ts|js|mjs|cjs)$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(new URL(file, root), "utf8");
      const lines = source.replace(/\n$/, "").split("\n").length;
      return lines > LINE_BUDGET ? [`${file}: ${lines} > ${LINE_BUDGET}`] : [];
    });
  expect(oversized).toEqual([]);
});
