import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PluginCatalog, officialPluginsDir } from "./pluginCatalog.ts";

test("compiled catalog discovers shipped plugins after relocation without the source tree", () => {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-catalog-"));
  try {
    const entry = join(root, "probe.ts");
    const binary = join(root, "probe");
    writeFileSync(entry, `import { PluginCatalog, officialPluginsDir } from ${JSON.stringify(resolve(import.meta.dir, "pluginCatalog.ts"))};
const catalog = new PluginCatalog([{dir: officialPluginsDir(), origin: "catalog"}]);
console.log(JSON.stringify({ids: catalog.list().map(p => p.id), diagnostics: catalog.diagnostics}));`);
    const build = Bun.spawnSync([process.execPath, "build", entry, "--compile", "--outfile", binary]);
    expect(build.exitCode).toBe(0);
    const stage = Bun.spawnSync(["bash", resolve(import.meta.dir, "../../../../scripts/stage-source-plugins.sh"), `${binary}.source-plugins`]);
    expect(stage.exitCode).toBe(0);
    expect(existsSync(`${binary}.source-plugins/gmail/map.test.ts`)).toBe(false);
    expect(existsSync(`${binary}.source-plugins/gmail/gmail.ts`)).toBe(true);
    const moved = join(root, "relocated");
    renameSync(binary, moved);
    renameSync(`${binary}.source-plugins`, `${moved}.source-plugins`);
    const run = Bun.spawnSync([moved], { cwd: tmpdir() });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual({
      ids: ["dingtalk", "feishu-user", "gmail", "jsonl-file"], diagnostics: []
    });
    renameSync(`${moved}.source-plugins`, `${moved}.missing`);
    const missing = JSON.parse(Bun.spawnSync([moved]).stdout.toString());
    expect(missing.ids).toEqual([]);
    expect(missing.diagnostics[0].reason).toContain("official source plugin directory is missing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test("source execution still discovers all official plugins", () => {
  const catalog = new PluginCatalog([{ dir: officialPluginsDir(), origin: "catalog" }]);
  expect(catalog.list().map(p => p.id)).toEqual(["dingtalk", "feishu-user", "gmail", "jsonl-file"]);
  expect(catalog.diagnostics).toEqual([]);
});
