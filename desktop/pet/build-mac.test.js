import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test.skipIf(process.platform !== "darwin")("Mac 更新沿用原安装位置和目录，保留同名的其他应用", () => {
  const root = mkdtempSync(join(tmpdir(), "xuanwu-install-"));
  const system = join(root, "Applications");
  const user = join(root, "home", "Applications");
  const source = join(root, "build", "玄武.app");
  const installed = join(user, "玄武.app");
  const other = join(system, "玄武.app");
  const install = () => Bun.spawnSync(["swift", join(import.meta.dir, "workspace/install.swift"), source, system, user]);
  const fixture = (path, id) => {
    mkdirSync(join(path, "Contents"), { recursive: true });
    writeFileSync(join(path, "Contents/Info.plist"),
      `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`);
  };
  try {
    fixture(source, "dev.xuanwu.pet");
    fixture(installed, "dev.xuanwu.pet");
    mkdirSync(system);
    const original = statSync(installed).ino;
    writeFileSync(join(installed, "Contents/obsolete"), "");
    for (const version of ["first", "second"]) {
      writeFileSync(join(source, "Contents/version"), version);
      const result = install();
      expect(result.stderr.toString()).toBe("");
      expect(result.stdout.toString().trim()).toBe(installed);
      expect(statSync(installed).ino).toBe(original);
      expect(readFileSync(join(installed, "Contents/version"), "utf8")).toBe(version);
      expect(existsSync(join(installed, "Contents/obsolete"))).toBe(false);
      expect(existsSync(other)).toBe(false);
    }
    fixture(other, "another.app");
    expect(install().exitCode).not.toBe(0);
    expect(readFileSync(join(other, "Contents/Info.plist"), "utf8")).toContain("another.app");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
