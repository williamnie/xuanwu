import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertOutsideRepository, ReplayOutputInsideRepositoryError } from "./outputGuard.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-replay-guard-"));
  roots.push(root);
  const repo = join(root, "repo");
  mkdirSync(join(repo, "backend-ts"), { recursive: true });
  return { root, repo };
}

test("replay output inside the repository is refused, including via a symlink", () => {
  const { root, repo } = fixture();
  for (const path of [repo, join(repo, "replay-out"), join(repo, "backend-ts", "..", "x", "y")]) {
    expect(() => assertOutsideRepository(path, repo)).toThrow(ReplayOutputInsideRepositoryError);
  }
  symlinkSync(join(repo, "backend-ts"), join(root, "link"));
  expect(() => assertOutsideRepository(join(root, "link", "out"), repo)).toThrow(ReplayOutputInsideRepositoryError);
});

test("paths outside the repository pass, including a sibling with the same prefix", () => {
  const { root, repo } = fixture();
  expect(assertOutsideRepository(join(root, "data"), repo)).toBe(join(root, "data"));
  expect(assertOutsideRepository(`${repo}-replay`, repo)).toBe(`${repo}-replay`);
});
