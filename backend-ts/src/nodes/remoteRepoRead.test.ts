import { describe, expect, test } from "bun:test";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createPiRepoReadActions } from "../pi/tools/repoReadActionTools.ts";
import { remoteProjectCwd } from "./projectLocation.ts";
import { readRemoteRepo } from "./remoteRepoRead.ts";
import { useTestNodeHub, waitUntil } from "./testing.ts";

const startNodeHub = useTestNodeHub();

async function hubWithFiles() {
  const fixture = await startNodeHub();
  const repo = await realpath(join(fixture.allowed, "repo"));
  await mkdir(join(repo, "src"), { recursive: true });
  await writeFile(join(repo, "src", "memory.ts"), "export const AUTH = [\"source_inferred\"];\nline two\n");
  await writeFile(join(repo, ".env"), "TOKEN=secret\n");
  return { ...fixture, cwd: remoteProjectCwd(fixture.nodeId, repo) };
}

describe("PI repository reads for remote projects", () => {
  test("excerpt, search and tree run on the node with the same bounds", async () => {
    const { cwd } = await hubWithFiles();
    expect(await readRemoteRepo(cwd, "excerpt", { path: "src/memory.ts", max_lines: 1 })).toMatchObject({
      excerpt: "export const AUTH = [\"source_inferred\"];", path: "src/memory.ts", source: "repo_read_excerpt"
    });
    const search = await readRemoteRepo(cwd, "search", { query: "source_inferred" }) as { results: Array<{ path: string }> };
    expect(search.results.map((item) => item.path)).toEqual(["src/memory.ts"]);
    const tree = await readRemoteRepo(cwd, "tree", { path: "." }) as { items: Array<{ path: string }> };
    expect(tree.items.map((item) => item.path)).toContain("src/memory.ts");
  });

  test("scope and sensitive-file rules still apply on the node", async () => {
    const { cwd, nodeId } = await hubWithFiles();
    await expect(readRemoteRepo(cwd, "excerpt", { path: "../outside.txt" })).rejects.toThrow(/project scope/);
    await expect(readRemoteRepo(cwd, "excerpt", { path: ".env" })).rejects.toThrow(/sensitive/);
    await expect(readRemoteRepo(remoteProjectCwd(nodeId, "/etc"), "tree", {})).rejects.toThrow(/allowed roots/);
  });

  test("an offline node reports the environment instead of missing code", async () => {
    const { agent, cwd, hub, nodeId } = await hubWithFiles();
    agent.stop();
    await waitUntil(() => !hub.isOnline(nodeId));
    await expect(readRemoteRepo(cwd, "tree", {})).rejects.toThrow(`node ${nodeId} is offline`);
  });

  test("PI repo tools route a node:// project through the node", async () => {
    const { cwd, database } = await hubWithFiles();
    const actions = createPiRepoReadActions(database, {
      project: { cwd, id: "remote" } as never, source: "test"
    } as never);
    const result = await actions.readRepoExcerpt({ path: "src/memory.ts", max_lines: 1 });
    expect(JSON.stringify(result)).toContain("source_inferred");
  });
});
