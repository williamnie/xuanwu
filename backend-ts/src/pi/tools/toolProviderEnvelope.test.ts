import { describe, expect, test } from "bun:test";
import { isToolPermission, isToolProviderKind } from "./toolProviderEnvelope.ts";

describe("Tool Provider envelope", () => {
  test("accepts supported provider kinds and permissions", () => {
    expect(isToolProviderKind("builtin")).toBe(true);
    expect(isToolProviderKind("cli")).toBe(true);
    expect(isToolProviderKind("mcp")).toBe(true);
    expect(isToolProviderKind("http")).toBe(true);
    expect(isToolProviderKind("browser")).toBe(true);
    expect(isToolProviderKind("feishu")).toBe(false);
    expect(isToolPermission("read")).toBe(true);
    expect(isToolPermission("write")).toBe(true);
    expect(isToolPermission("dangerous")).toBe(true);
    expect(isToolPermission("admin")).toBe(false);
  });

});
