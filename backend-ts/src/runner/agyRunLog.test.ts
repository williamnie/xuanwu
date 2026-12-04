import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listIssueEvents } from "../db/repositories/issueEvents.ts";
import { AcpTransport } from "../providers/antigravity/acpTransport.ts";
import { AntigravityExecutorProvider } from "../providers/antigravity/provider.ts";
import { runtimeFixture } from "./providerRuntimeTestFixtures.ts";

test("an agy run keeps its final reply and reads an outcome marker split across chunks", async () => {
  const { db, issueId, run } = await runtimeFixture("normal");
  const dir = mkdtempSync(join(tmpdir(), "xw-agy-log-"));
  const env = { FAKE_ACP_STATE: join(dir, "state.json") };
  const provider = new AntigravityExecutorProvider({ command: process.execPath, configDir: "xw-test-isolated", cwd: dir, env, timeoutMs: 10_000 }, {
    home: dir,
    transportFactory: () => new AcpTransport({ command: process.execPath, args: [join(import.meta.dir, "../../test-support/fakeAcpAgent.ts")], env })
  });
  try {
    await run(provider, { cwd: dir, prompt: "SPLIT_OUTCOME CMD:git status" });
    const replies = listIssueEvents(db, issueId, { limit: 100, types: ["issue.log"] })
      .map((event) => JSON.parse(event.payload)).filter((payload) => payload.payload?.item_type === "agentMessage");
    expect(replies.map((payload) => payload.text)).toEqual(["改好了，测试通过。\n\nRUNNER_OUTCOME: completed"]);
    const outcomes = listIssueEvents(db, issueId, { limit: 10, types: ["issue.runner_outcome"] });
    expect(outcomes.map((event) => JSON.parse(event.payload).outcome)).toEqual(["completed"]);
  } finally {
    await provider.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
