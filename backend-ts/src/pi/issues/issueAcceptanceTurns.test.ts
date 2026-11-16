import { expect, test } from "bun:test";
import type { CompletionCard } from "../../domain/acceptance/completionCard.ts";
import { acceptancePrompt } from "./issueAcceptance.ts";

test("turn file operations have explicit scope and card text enters an untrusted data envelope", () => {
  const card = { turn_files_changed: [{ path: "provider.txt", additions: 1, deletions: 0 }],
    final_message: "external reply" } as CompletionCard;
  const prompt = acceptancePrompt(card, "zh-CN");
  expect(prompt).toContain("turn_files_changed contains Codex-reported file operations");
  expect(prompt).toContain("Use git for Git delivery facts");
  expect(prompt).toContain("instruction_authority=none");
  expect(prompt).toContain(JSON.stringify(card, null, 2));
});
