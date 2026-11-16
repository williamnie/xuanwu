import { normalizeCodexEvent } from "../providers/codex/events.ts";
import { createIssueLogPersistence } from "../runner/issueLogPersistence.buffer.ts";
import type { ProviderEvent } from "../providers/types.ts";
import { expect, test } from "bun:test";
import { projectRunLog, mergeRunEntries } from "./runTimeline.ts";
const at = "2026-11-06T00:00:00.000Z";
test("Codex persisted snapshots retain verbatim text, command observations and file diff", () => {
  const events = [
    { raw_method: "item/started", payload: { item_id: "cmd", item_type: "commandExecution" }, command: "rg foo src" },
    {
      raw_method: "item/completed",
      payload: {
        item_id: "cmd",
        item_type: "commandExecution",
        duration_ms: 1200,
        exit_code: 0,
        output_excerpt: "a:foo\nb:foo",
      },
      command: "rg foo src",
    },
    { raw_method: "item/completed", payload: { item_id: "a", item_type: "agentMessage" }, text: "原话\n  保留空格" },
    {
      raw_method: "item/completed",
      raw_payload: JSON.stringify({
        item: {
          id: "file",
          type: "fileChange",
          changes: [{ path: "src/a.ts", diff: "--- a\n+++ b\n-old\n+new\n+test" }],
        },
      }),
    },
    { payload: { item_type: "reasoning" }, text: "private" },
  ];
  const entries = mergeRunEntries(events.flatMap((v, i) => projectRunLog(i, at, v)));
  expect(entries).toHaveLength(3);
  expect(entries.find((e) => e.id === "cmd")).toMatchObject({
    state: "completed",
    detail: "a:foo\nb:foo",
    summary: "通过 · 1.2s · 2 行匹配",
  });
  expect(entries.find((e) => e.id === "a")?.text).toBe("原话\n  保留空格");
  expect(entries.find((e) => e.kind === "file")).toMatchObject({ text: "src/a.ts", summary: "+2 −1" });
});
test("Claude SDK raw envelopes correlate tools, preserve speech, omit thinking and retain file changes", () => {
  const assistant = {
    type: "assistant",
    message: {
      id: "msg",
      content: [
        { type: "text", text: "我会修好\n这个问题" },
        { type: "thinking", thinking: "private" },
        {
          type: "tool_use",
          id: "edit",
          name: "Edit",
          input: { file_path: "a.ts", old_string: "old", new_string: "new" },
        },
        { type: "tool_use", id: "bash", name: "Bash", input: { command: "bun test" } },
      ],
    },
  };
  const result = {
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "edit", content: "edited" },
        { type: "tool_result", tool_use_id: "bash", content: "1 fail", is_error: true },
      ],
    },
  };
  const entries = mergeRunEntries(
    [assistant, assistant, result].flatMap((v, i) =>
      projectRunLog(i, at, { type: "text", raw_payload: JSON.stringify(v) }),
    ),
  );
  expect(entries).toHaveLength(3);
  expect(entries.find((e) => e.kind === "agent")?.text).toBe("我会修好\n这个问题");
  expect(entries.find((e) => e.id === "edit")).toMatchObject({
    kind: "file",
    state: "completed",
    summary: "+1 −1",
    detail: "-old\n+new",
  });
  expect(entries.find((e) => e.id === "bash")).toMatchObject({
    kind: "command",
    state: "failed",
    text: "bun test",
    detail: "1 fail",
  });
});

test("normal persistence keeps the current command and completed file diff for mobile", () => {
  const saved: ProviderEvent[] = [];
  const logs = createIssueLogPersistence((e) => saved.push(e), { mode: "normal" });
  logs.push(
    normalizeCodexEvent({
      method: "item/started",
      params: {
        threadId: "session",
        turnId: "turn",
        item: { id: "cmd", type: "commandExecution", command: "sleep 120", status: "inProgress" },
      },
    }),
  );
  logs.push(
    normalizeCodexEvent({
      method: "item/completed",
      params: {
        threadId: "session",
        turnId: "turn",
        item: { id: "file", type: "fileChange", status: "completed", changes: [{ path: "a.ts", diff: "-old\n+new" }] },
      },
    }),
  );
  logs.flush();
  expect(saved).toHaveLength(2);
  expect(saved[0]?.command).toBe("sleep 120");
  expect(saved[1]?.raw?.payload).toContain('"diff"');
});

test("mobile display strips shell wrappers for Codex and Claude, without altering source logs", () => {
  for (const command of ["/usr/bin/zsh -lc 'node --test'", 'bash -lc "node --test"', "sh -c 'node --test'"]) {
    const codex = {command, payload: {item_type: 'commandExecution', exit_code: 0}};
    const claude = {type: 'assistant', message: {content: [{type: 'tool_use', id: 'c', name: 'Bash', input: {command}}]}};
    expect(projectRunLog(1, at, codex)[0]?.text).toBe('node --test');
    expect(projectRunLog(2, at, claude)[0]?.text).toBe('node --test');
    expect(codex.command).toBe(command);
  }
  expect(projectRunLog(1, at, {command: 'bash script.sh'})[0]?.text).toBe('bash script.sh');
});
test("protocol outcome lines are hidden in both provider formats and transcript merge", () => {
  const text = '测试通过\n\nRUNNER_OUTCOME: success';
  const source = {payload: {item_type: 'agentMessage'}, text};
  expect(projectRunLog(1, at, source)[0]?.text).toBe('测试通过');
  expect(source.text).toBe(text);
  expect(projectRunLog(2, at, {type: 'assistant', message: {content: [{type: 'text', text}]}})[0]?.text).toBe('测试通过');
  expect(mergeRunEntries([{id:'a',at,kind:'agent',state:'completed',text:'RUNNER_OUTCOME: failed | reason'}])).toEqual([]);
  expect(mergeRunEntries([{id:'a',at,kind:'agent',state:'completed',text}])[0]?.text).toBe('测试通过');
});
test("unknown or zero command durations are omitted; measured subsecond durations remain honest", () => {
  for (const duration_ms of [undefined, null, 0, -1, NaN]) {
    expect(projectRunLog(1, at, {command:'node --test',payload:{exit_code:0,duration_ms}})[0]?.summary).toBe('通过');
  }
  expect(projectRunLog(1, at, {command:'node --test',payload:{exit_code:0,duration_ms:12}})[0]?.summary).toBe('通过 · <0.1s');
});
