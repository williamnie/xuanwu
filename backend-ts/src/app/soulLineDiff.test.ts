import { expect, test } from "bun:test";
import { useTestDatabase } from "../testing/harness.ts";
import { soulLineDiff } from "./soulChangeProjection.ts";

const open = useTestDatabase();

for (const [before, after] of [
  ["", "第一行\n"], ["旧行\n", ""], ["a\na\nb\n", "a\nb\na\n"],
  ["# 标题\n\n保留\n末尾", "# 标题\n新增\n\n保留\n末尾"],
  ["a\n".repeat(1500), "b\n".repeat(1500)]
]) test(`line comparison reconstructs both inputs (${before!.length}/${after!.length})`, () => {
  const lines = soulLineDiff(before!, after!);
  expect(lines.filter(line => line.kind !== "added").map(line => line.text).join("\n")).toBe(before!);
  expect(lines.filter(line => line.kind !== "removed").map(line => line.text).join("\n")).toBe(after!);
});

test("default revision and missing historical revision are explicit", async () => {
  const { soulChangeFields } = await import("./soulChangeProjection.ts");
  const { DEFAULT_SOUL } = await import("../pi/soul/soul.ts");
  const db = await open();
  const action = (expected_revision: number) => ({ action_type: "soul.update", payload_json: JSON.stringify({ content: "新内容", reason: "理由", expected_revision }) });
  expect(soulChangeFields(db, action(0)).soul_change?.before).toBe(DEFAULT_SOUL());
  expect(soulChangeFields(db, action(999)).soul_change).toMatchObject({ before: null, after: "新内容", lines: [] });
});
