import { describe, expect, test } from "bun:test";
import { asProviderId, isProviderId, type ProviderExecutionRef } from "./types.ts";

describe("P1: ProviderId branded 校验", () => {
  test("合法 ID 通过并保持值", () => {
    for (const id of ["codex", "claude", "fake-resumable", "pi-coding-agent", "qoder", "a.b-c_1"]) {
      expect(String(asProviderId(id))).toBe(id);
      expect(isProviderId(id)).toBe(true);
    }
  });

  test("非法 ID fail closed（冒号/空/大写开头/超长）", () => {
    for (const id of ["codex:thread", "", "Codex", "x".repeat(65), "a b"]) {
      expect(() => asProviderId(id)).toThrow(/invalid provider id/);
      expect(isProviderId(id)).toBe(false);
    }
  });
});

describe("P1: ProviderExecutionRef 与 legacy SessionRef 映射", () => {

});
