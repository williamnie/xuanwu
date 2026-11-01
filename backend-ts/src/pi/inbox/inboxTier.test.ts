import { expect, test } from "bun:test";
import { resolveInboxTier, systemDefaultTier, verifyIsSelf } from "./inboxTier.ts";

test("system default: direct triage, everything else context_only", () => {
  expect(systemDefaultTier("direct")).toBe("triage");
  expect(systemDefaultTier("group")).toBe("context_only");
  expect(systemDefaultTier("email_thread")).toBe("context_only");
  expect(systemDefaultTier("other")).toBe("context_only");
});

test("tier priority: chat > person > plugin > system", () => {
  const plugin = { direct: "context_only", group: "triage" } as const;
  expect(resolveInboxTier({ chatType: "group", chatOverride: "excluded", personOverride: "triage", pluginDefaults: plugin }))
    .toEqual({ tier: "excluded", from: "chat" });
  expect(resolveInboxTier({ chatType: "group", chatOverride: "", personOverride: "excluded", pluginDefaults: plugin }))
    .toEqual({ tier: "excluded", from: "person" });
  expect(resolveInboxTier({ chatType: "group", pluginDefaults: plugin })).toEqual({ tier: "triage", from: "plugin" });
  expect(resolveInboxTier({ chatType: "email_thread", pluginDefaults: plugin })).toEqual({ tier: "context_only", from: "system" });
  expect(resolveInboxTier({ chatType: "direct" })).toEqual({ tier: "triage", from: "system" });
});

test("is_self can only be upgraded from false to true", () => {
  expect(verifyIsSelf(false, "u-self", ["u-other", " u-self "])).toEqual({ isSelf: true, corrected: true });
  expect(verifyIsSelf(true, "u-unknown", ["u-self"])).toEqual({ isSelf: true, corrected: false });
  expect(verifyIsSelf(false, "u-alice", ["u-self"])).toEqual({ isSelf: false, corrected: false });
  expect(verifyIsSelf(false, "", [""])).toEqual({ isSelf: false, corrected: false });
});
