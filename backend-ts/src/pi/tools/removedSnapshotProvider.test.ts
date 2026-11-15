import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { loadAssistantToolRegistrySnapshot } from "./toolRegistrySnapshot.ts";
import { invokeReadOnlyAssistantTool, ToolInvocationNotFoundError } from "./readOnlyToolInvocation.ts";

const openFixture = useTestDatabase();

test("registry omits the removed snapshot provider and retains skill tools", async () => {
  const snapshot = loadAssistantToolRegistrySnapshot(await openFixture());
  expect(snapshot.providers.some((provider) => provider.id === "browser-readonly")).toBe(false);
  expect(snapshot.tools.some((tool) => tool.provider_id === "browser-readonly")).toBe(false);
  for (const name of ["skill_use", "skill_library_list"]) {
    expect(snapshot.tools.some((tool) => tool.name === name)).toBe(true);
  }
});

test("removed snapshot tool cannot be invoked", async () => {
  await expect(invokeReadOnlyAssistantTool({
    db: await openFixture(), providerID: "browser-readonly", toolName: "read_page_context"
  })).rejects.toBeInstanceOf(ToolInvocationNotFoundError);
});
