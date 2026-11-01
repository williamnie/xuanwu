import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getSyncOutbox } from "../../db/repositories/imReplyOutbox.ts";
import { listPiGuardianAlerts } from "../../db/repositories/pi/guardianAlerts.ts";
import type { SendRequest } from "./pluginActions.ts";
import { buildSourcePluginSendEnvelope, confirmSourcePluginSend, dispatchSourcePluginOutbox, enqueueSourcePluginSend, SourcePluginSendRejected, SOURCE_PLUGIN_SEND_UNKNOWN_ALERT } from "./pluginOutbox.ts";
import { eventLine, printLines, SLEEP_FOREVER, waitFor, withPluginEnv, writeFakePlugin, type PluginTestEnv } from "./sourcePluginTestSupport.ts";
import { SourcePluginRuntime } from "./sourcePluginRuntime.ts";

/**
 * 假 send 脚本：按 stdin 里的 text 决定行为，并把每次调用追加到 calls.log（用来断言没有重发）。
 * ok → 回执 + 0；unknown → 3；fail → 1；hang → 不退出（宿主超时）。
 */
const SEND_SCRIPT = `
  import { appendFileSync } from "node:fs";
  const input = JSON.parse(await Bun.stdin.text());
  appendFileSync("calls.log", JSON.stringify(input) + "\\n");
  if (input.text.startsWith("ok")) {
    console.log("progress line");
    console.log(JSON.stringify({ type: "receipt", provider_message_ref: "sent-" + input.idempotency_key }));
    process.exit(0);
  }
  if (input.text.startsWith("unknown")) { console.error("network dropped after write"); process.exit(3); }
  if (input.text.startsWith("fail")) { console.error("error: rejected by server"); process.exit(1); }
  setInterval(() => {}, 1000);
`;

async function sendRuntime(env: PluginTestEnv, streamScript = SLEEP_FOREVER): Promise<SourcePluginRuntime> {
  const dir = writeFakePlugin(env.pluginsDir, "chat", streamScript, {
    mode: "stream", stop_grace_ms: 1000,
    send: { command: { executable: "bun", args: ["send.ts"] }, timeout_ms: 30_000, idempotent: true }
  });
  writeFileSync(join(dir, "send.ts"), SEND_SCRIPT);
  const runtime = new SourcePluginRuntime({
    db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {},
    supervisor: { sendTimeoutMs: 800, backoffMs: [50] }
  });
  await runtime.registry.install("chat");
  await runtime.enable("chat");
  return runtime;
}

function envelope(text: string, key: string, overrides: Partial<Parameters<typeof buildSourcePluginSendEnvelope>[0]> = {}) {
  return buildSourcePluginSendEnvelope({
    source: "chat", replyTarget: { to: "u-a" }, text, actionId: `pi_action:${key}`,
    actionGateRef: `pi_actions:${key}:approved`, idempotencyKey: key, ...overrides
  });
}

function calls(env: PluginTestEnv): Array<Record<string, unknown>> {
  const file = join(env.pluginsDir, "chat", "calls.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}

test("send exit 0: outbox sent with the receipt ref; stdin carries the envelope fields, not the command line", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    const { record } = enqueueSourcePluginSend(env.db, envelope("ok 你好", "k-ok", { quoteRef: "q-1" }));
    const result = await runtime.dispatchOutbox();
    expect(result).toMatchObject({ processed: 1, sent: 1 });
    const row = getSyncOutbox(env.db, record.id)!;
    expect([row.status, row.provider_request_ref, row.attempt_count]).toEqual(["sent", "sent-k-ok", 1]);
    expect(calls(env)).toEqual([{ idempotency_key: "k-ok", reply_target: { to: "u-a" }, text: "ok 你好", quote_ref: "q-1" }]);
    // Sent rows are never dispatched again.
    expect((await runtime.dispatchOutbox()).processed).toBe(0);
    expect(calls(env).length).toBe(1);
    expect(runtime.supervisor("chat")!.snapshot().state).toBe("healthy");
    await runtime.stop();
  });
});

test("send exit 3: result unknown → outbox unknown + Attention, never re-sent", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    const { record } = enqueueSourcePluginSend(env.db, envelope("unknown hi", "k-unknown"));
    expect(await runtime.dispatchOutbox()).toMatchObject({ processed: 1, unknown: 1, retry: 0 });
    const row = getSyncOutbox(env.db, record.id)!;
    expect(row.status).toBe("unknown");
    expect(row.last_error).toContain("result unknown");
    const alerts = listPiGuardianAlerts(env.db, { alertType: SOURCE_PLUGIN_SEND_UNKNOWN_ALERT });
    expect(alerts.map((alert) => [alert.run_group_id, alert.status])).toEqual([[`source-plugin-send:${record.id}`, "open"]]);
    const attentionRef = env.db.sqlite.query<{ attention_ref: string }, [number]>("select attention_ref from sync_outbox where id=?").get(record.id)!.attention_ref;
    expect(attentionRef).toBe(`pi_guardian_alerts:${alerts[0]!.id}`);

    // Repeated dispatch rounds and re-enqueueing the same idempotency key do not send again.
    await runtime.dispatchOutbox();
    await runtime.dispatchOutbox();
    expect(enqueueSourcePluginSend(env.db, envelope("unknown hi", "k-unknown")).created).toBe(false);
    await runtime.dispatchOutbox();
    expect(calls(env).length).toBe(1);
    expect(runtime.supervisor("chat")!.snapshot().state).toBe("degraded");

    // Only the user resolves it; resolution closes the Attention item and still does not send.
    expect(confirmSourcePluginSend(env.db, record.id, "not_sent", { actor: "user" })).toBe(true);
    expect(getSyncOutbox(env.db, record.id)!.status).toBe("failed");
    expect(listPiGuardianAlerts(env.db, { alertType: SOURCE_PLUGIN_SEND_UNKNOWN_ALERT })[0]!.status).toBe("resolved");
    expect(confirmSourcePluginSend(env.db, record.id, "sent")).toBe(false);
    await runtime.dispatchOutbox();
    expect(calls(env).length).toBe(1);
    await runtime.stop();
  });
});

test("send timeout: treated as result unknown and never re-sent", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    const { record } = enqueueSourcePluginSend(env.db, envelope("hang", "k-hang"));
    const started = Date.now();
    expect(await runtime.dispatchOutbox()).toMatchObject({ unknown: 1 });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(getSyncOutbox(env.db, record.id)).toMatchObject({ status: "unknown" });
    expect(getSyncOutbox(env.db, record.id)!.last_error).toContain("timed out");
    await runtime.dispatchOutbox();
    expect(calls(env).length).toBe(1);
    await runtime.stop();
  });
});

test("send other exit codes: not sent → retried with the same idempotency key, at most 2 retries", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    const { record } = enqueueSourcePluginSend(env.db, envelope("fail please", "k-fail"));
    const later = () => new Date(Date.now() + 3600_000);
    expect(await runtime.dispatchOutbox()).toMatchObject({ retry: 1 });
    expect(getSyncOutbox(env.db, record.id)).toMatchObject({ status: "retry", attempt_count: 1 });
    expect(getSyncOutbox(env.db, record.id)!.last_error).toContain("exited with code 1");
    // Cooldown holds the retry back.
    expect((await runtime.dispatchOutbox()).processed).toBe(0);
    // Past the cooldown: second and third attempts, then failed for good.
    const send = (source: string, request: SendRequest) => runtime.supervisor(source)!.send(request);
    expect(await dispatchSourcePluginOutbox({ db: env.db, send, now: later })).toMatchObject({ retry: 1 });
    expect(await dispatchSourcePluginOutbox({ db: env.db, send, now: () => new Date(Date.now() + 7200_000) })).toMatchObject({ failed: 1 });
    expect(getSyncOutbox(env.db, record.id)).toMatchObject({ status: "failed", attempt_count: 3 });
    expect(await dispatchSourcePluginOutbox({ db: env.db, send, now: () => new Date(Date.now() + 9000_000) })).toMatchObject({ processed: 0 });
    expect(calls(env).map((call) => call.idempotency_key)).toEqual(["k-fail", "k-fail", "k-fail"]);
    await runtime.stop();
  });
});

test("send while the plugin is not running is a plain failure (retryable), not unknown", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    await runtime.disable("chat");
    const { record } = enqueueSourcePluginSend(env.db, envelope("ok", "k-off"));
    expect(await runtime.dispatchOutbox()).toMatchObject({ retry: 1, unknown: 0 });
    expect(getSyncOutbox(env.db, record.id)!.last_error).toContain("not running");
    expect(calls(env).length).toBe(0);
    await runtime.stop();
  });
});

test("only human-approved ADR-0064 envelopes are accepted", async () => {
  await withPluginEnv(async (env) => {
    const policy = { ...envelope("ok", "k-1"), authorization: { action_gate_ref: "x", authority: "deterministic_policy" as const, decision: "allow" as const } };
    expect(() => enqueueSourcePluginSend(env.db, policy)).toThrow(SourcePluginSendRejected);
    expect(() => enqueueSourcePluginSend(env.db, envelope("ok", "k-2", { actionGateRef: "" }))).toThrow(/action_gate_ref/);
    expect(() => enqueueSourcePluginSend(env.db, envelope("x".repeat(2001), "k-3"))).toThrow(/2000/);
    expect(() => enqueueSourcePluginSend(env.db, envelope("ok", "k-4", { replyTarget: undefined as never }))).toThrow(/reply_target/);
    expect(enqueueSourcePluginSend(env.db, envelope("ok", "k-5")).created).toBe(true);
  });
});

test("echo of a xuanwu-sent message is marked origin=xuanwu_sent, whether it arrives before or after the receipt", async () => {
  await withPluginEnv(async (env) => {
    // The stream pushes the echo of k-early immediately (before any send), and the echo of k-late later.
    const runtime = await sendRuntime(env, `
      ${printLines([eventLine("sent-k-early", { is_self: true, sender: { key: "u-self", name: "me" } })])}
      await Bun.sleep(1500);
      ${printLines([eventLine("sent-k-late", { is_self: true, sender: { key: "u-self", name: "me" } }), eventLine("other", {})])}
      ${SLEEP_FOREVER}
    `);
    const origin = (id: string) => env.db.sqlite.query<{ origin: string }, [string]>("select origin from external_events where external_id=?").get(id)?.origin;
    await waitFor(() => origin("sent-k-early") !== undefined, 3000, "early echo");
    expect(origin("sent-k-early")).toBe("");
    enqueueSourcePluginSend(env.db, envelope("ok early", "k-early"));
    enqueueSourcePluginSend(env.db, envelope("ok late", "k-late"));
    expect(await runtime.dispatchOutbox()).toMatchObject({ sent: 2 });
    expect(origin("sent-k-early")).toBe("xuanwu_sent");
    await waitFor(() => origin("other") !== undefined, 4000, "late echo");
    expect(origin("sent-k-late")).toBe("xuanwu_sent");
    expect(origin("other")).toBe("");
    await runtime.stop();
  });
});

test("a send interrupted by a host crash (row left in sending) becomes unknown on the next start", async () => {
  await withPluginEnv(async (env) => {
    const runtime = await sendRuntime(env);
    await runtime.stop();
    const { record } = enqueueSourcePluginSend(env.db, envelope("ok", "k-crash"));
    env.db.sqlite.run("update sync_outbox set status='sending', attempt_count=1 where id=?", [record.id]);
    const next = new SourcePluginRuntime({ db: env.db, roots: [{ dir: env.pluginsDir, origin: "local" }], outboxIntervalMs: 0, log: () => {} });
    await next.start();
    expect(getSyncOutbox(env.db, record.id)!.status).toBe("unknown");
    expect(await next.dispatchOutbox()).toMatchObject({ processed: 0 });
    expect(calls(env).length).toBe(0);
    await next.stop();
  });
});
