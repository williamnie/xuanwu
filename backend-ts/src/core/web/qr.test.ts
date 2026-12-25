import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { qr } from "./qr.ts";

/** 用别人写的扫码程序认一遍，不是自己验自己。 */
test.skipIf(!Bun.which("zbarimg"))("画出来的二维码扫得出原文", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xuanwu-qr-"));
  try {
    for (let i = 0; i < 12; i++) {
      const text = i ? `xuanwu://pair?hub=http://192.168.50.${i * 20}:3572&token=xw_${randomBytes(24).toString("base64url")}` : "x".repeat(106);
      const zoom = 4, quiet = 4, side = (41 + quiet * 2) * zoom;
      const cells = qr(text);
      const pixels = Array.from({ length: side }, (_, y) => Array.from({ length: side }, (_, x) => cells[Math.floor(y / zoom) - quiet]?.[Math.floor(x / zoom) - quiet] ? 0 : 255));
      writeFileSync(join(dir, "code.pgm"), Buffer.concat([Buffer.from(`P5 ${side} ${side} 255\n`), Buffer.from(pixels.flat())]));
      expect((await Bun.$`zbarimg -q --raw ${join(dir, "code.pgm")}`.text()).trim()).toBe(text);
    }
    expect(() => qr("x".repeat(107))).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
