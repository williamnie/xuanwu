import { expect, test } from "bun:test";
import { findInboxChat } from "../../db/repositories/inbox/inboxChats.ts";
import { validateInboundEnvelope } from "../channelConnectorContracts.ts";
import { validateSourceEventLine } from "../../pi/inbox/sourceEvent.ts";
import { eventLine, withPluginEnv } from "./sourcePluginTestSupport.ts";
import { CURSOR_MAX_BYTES, SourceEventSink, toInboundEnvelope } from "./sourceEventSink.ts";

const FUTURE = new Date("2030-01-01T00:00:00.000Z");

test("event lines become an ADR-0064 inbound envelope and are stored under the plugin's own source", async () => {
  await withPluginEnv(async ({ db }) => {
    const sink = new SourceEventSink({ db, source: "demo", selfIds: () => ["u-self"], now: () => FUTURE });
    // A plugin cannot pick its own source or trust level.
    const outcome = sink.handleLine(JSON.stringify(eventLine("m1", { source: "other-plugin", trust_level: "trusted" } as never)));
    expect(outcome.kind).toBe("event");
    const row = db.sqlite.query<{ source: string; trust_level: string; event_type: string }, []>(
      "select source, trust_level, event_type from external_events where external_id='m1'"
    ).get();
    expect(row).toEqual({ source: "demo", trust_level: "untrusted", event_type: "message" });
    expect(findInboxChat(db, "demo", "chat-a")).not.toBeNull();

    // Host re-checks is_self against self_id settings.
    const corrected = sink.handleLine(JSON.stringify(eventLine("m2", { sender: { key: "u-self", name: "me" } })));
    expect(corrected.kind === "event" && corrected.result.status === "stored" && corrected.result.selfCorrected).toBe(true);
    const duplicate = sink.handleLine(JSON.stringify(eventLine("m1")));
    expect(duplicate.kind === "event" && duplicate.result.status).toBe("duplicate");
  });
});

test("cursor, status and invalid lines", async () => {
  await withPluginEnv(async ({ db }) => {
    const sink = new SourceEventSink({ db, source: "demo", selfIds: () => [] });
    expect(sink.handleLine('{"type":"cursor","cursor":"abc"}')).toEqual({ kind: "cursor", cursor: "abc" });
    expect(sink.handleLine(JSON.stringify({ type: "cursor", cursor: "x".repeat(CURSOR_MAX_BYTES + 1) })))
      .toEqual({ kind: "invalid", reason: "cursor_too_large" });
    expect(sink.handleLine('{"type":"cursor","cursor":""}')).toEqual({ kind: "invalid", reason: "invalid_cursor" });
    expect(sink.handleLine('{"type":"status","state":"auth_required","detail":"login"}'))
      .toEqual({ kind: "status", state: "auth_required", detail: "login" });
    expect(sink.handleLine('{"type":"status","state":"weird"}')).toEqual({ kind: "invalid", reason: "invalid_status" });
    expect(sink.handleLine("not json")).toEqual({ kind: "invalid", reason: "invalid_json" });
    expect(sink.handleLine("[1]")).toEqual({ kind: "invalid", reason: "not_an_object" });
    expect(sink.handleLine('{"type":"receipt"}')).toEqual({ kind: "invalid", reason: "unknown_type" });
    expect(sink.handleLine(JSON.stringify(eventLine("m3", { is_self: undefined })))).toEqual({ kind: "invalid", reason: "missing_is_self" });
  });
});

test("database failures are reported as errors, not swallowed", async () => {
  await withPluginEnv(async ({ db }) => {
    const sink = new SourceEventSink({ db, source: "demo", selfIds: () => [] });
    db.sqlite.run("drop table inbox_chats");
    const outcome = sink.handleLine(JSON.stringify(eventLine("m4")));
    expect(outcome.kind).toBe("error");
  });
});

test("long event ids still produce a conformant envelope", () => {
  const validated = validateSourceEventLine(eventLine("i".repeat(500)));
  if (!validated.ok) throw new Error(validated.reason);
  const envelope = toInboundEnvelope("demo", validated.event);
  expect(validateInboundEnvelope(envelope)).toEqual({ ok: true, errors: [] });
  expect(envelope.audit.idempotency_key.startsWith("sha256:")).toBe(true);
});
