import { expect, test } from "bun:test";
import { alwaysAllowableProgram, hasUnquotedShellMeta, isReadOnlyHostCommand, isSafeDevCommand } from "./hostShell.ts";

test("metacharacters inside single quotes (or plain double quotes) don't make a search need approval", () => {
  // 线上 2026-11-19 卡了 10 分钟的那条命令。
  expect(isReadOnlyHostCommand("rg -n --glob '*.ts' --glob '*.md' --max-count 5 'actions_json|target_skill_key|actions\\.json' src docs")).toBe(true);
  expect(isReadOnlyHostCommand(`grep -rn "a|b" src`)).toBe(true);
  expect(hasUnquotedShellMeta("rg 'x' ; rm -rf ~")).toBe(true);
  expect(hasUnquotedShellMeta(`cat "$HOME/.zshrc"`)).toBe(true);
  expect(hasUnquotedShellMeta("echo `id`")).toBe(true);
  expect(hasUnquotedShellMeta("rg 'a' | sh")).toBe(true);
  expect(isReadOnlyHostCommand("rg --pre sh x")).toBe(false);
  expect(isReadOnlyHostCommand("rg --pre=./run.sh x")).toBe(false);
  expect(isReadOnlyHostCommand("cat '.env'")).toBe(false);
  expect(alwaysAllowableProgram("jq '.a | .b' f.json")).toBe("jq");
});

test("common build / test / check commands run without approval; destructive and remote-changing ones still ask", () => {
  for (const command of [
    "git fetch origin", "git stash list", "bun test src/pi", "bun run build", "npm run lint", "pnpm run typecheck",
    "npm test", "cargo test", "go test ./...", "make test", "bunx tsc --noEmit -p .", "python3 -m pytest -q", "flutter analyze"
  ]) expect([command, isSafeDevCommand(command)]).toEqual([command, true]);
  for (const command of [
    "git push origin main", "git pull", "git reset --hard", "git fetch --prune", "git -c core.pager=sh log",
    "bun run deploy", "npm run release", "npm publish", "rm -rf build", "make deploy", "cargo publish",
    "bun test; rm -rf ~", "bun run build && ./deploy.sh", "bunx vercel deploy", "./deploy.sh", "/tmp/x/bun test", "bun test ~/.ssh"
  ]) expect([command, isSafeDevCommand(command)]).toEqual([command, false]);
});

test("trailing help does not authorize executable arguments", () => {
  for (const command of ['python3 -c "pass" -h', "docker run image -h", "npx pkg -h", "uv run x.py -h"]) {
    expect(isReadOnlyHostCommand(command)).toBe(false);
  }
  expect(isReadOnlyHostCommand("xuanwu attachment get --help")).toBe(true);
});
