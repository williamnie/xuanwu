import { t } from "./i18n.ts";
/**
 * 把一小段文字画成二维码。只做一种规格（版本 6、纠错 M、掩码 0），最多 106 个字节，配对码够用。
 * 返回 41×41 的格子，真是黑。
 */
const SIZE = 41;
const DATA = 108;
const BLOCKS = 4;
const EC = 16;

export function qr(text: string): boolean[][] {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > DATA - 2) throw new Error(t("qrTooLong"));
  // 模式 0100、长度、正文、结束 0000，不够的用两个固定字节轮着补。
  const nibbles = [4, bytes.length >> 4, bytes.length & 15, ...bytes.flatMap(byte => [byte >> 4, byte & 15]), 0];
  const data = Array.from({ length: nibbles.length / 2 }, (_, i) => nibbles[i * 2] << 4 | nibbles[i * 2 + 1]);
  for (let pad = 0xec; data.length < DATA; pad ^= 0xec ^ 0x11) data.push(pad);

  const each = DATA / BLOCKS;
  const blocks = Array.from({ length: BLOCKS }, (_, i) => data.slice(i * each, (i + 1) * each));
  const checks = blocks.map(remainder);
  const stream = [...Array.from({ length: each }, (_, i) => blocks.map(block => block[i])), ...Array.from({ length: EC }, (_, i) => checks.map(check => check[i]))].flat();

  const cells: Array<Array<boolean | undefined>> = Array.from({ length: SIZE }, () => Array(SIZE).fill(undefined));
  const set = (x: number, y: number, dark: boolean) => { if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) cells[y][x] = dark; };
  /** 一圈一圈的方块：三个大的定位，一个小的校正。 */
  const rings = (cx: number, cy: number, radius: number, dark: number[]) => {
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) set(cx + dx, cy + dy, dark.includes(Math.max(Math.abs(dx), Math.abs(dy))));
  };
  for (let i = 0; i < SIZE; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [x, y] of [[3, 3], [SIZE - 4, 3], [3, SIZE - 4]]) rings(x, y, 4, [0, 1, 3]);
  rings(34, 34, 2, [0, 2]);
  // 纠错 M、掩码 0 的格式信息是固定的一串，写两遍。
  const format = 0b101010000010010;
  const bit = (i: number) => (format >> i & 1) === 1;
  for (let i = 0; i < 15; i++) {
    if (i < 8) { set(8, i < 6 ? i : i + 1, bit(i)); set(SIZE - 1 - i, 8, bit(i)); }
    else { set(i === 8 ? 7 : 14 - i, 8, bit(i)); set(8, SIZE - 15 + i, bit(i)); }
  }
  set(8, SIZE - 8, true);

  // 正文从右下角开始，两列一组上下来回走，跳过上面那些。
  let at = 0;
  for (let right = SIZE - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < SIZE; i++) for (const x of [right, right - 1]) {
      const y = up ? SIZE - 1 - i : i;
      if (cells[y][x] !== undefined) continue;
      const dark = at < stream.length * 8 && (stream[at >> 3] >> (7 - (at & 7)) & 1) === 1;
      at++;
      cells[y][x] = dark !== ((x + y) % 2 === 0);
    }
  }
  return cells as boolean[][];
}

/** 纠错码：在 GF(256) 里除以生成多项式，取余数。 */
function remainder(block: number[]): number[] {
  const times = (a: number, b: number) => { let out = 0; for (let i = 7; i >= 0; i--) { out = out << 1 ^ (out >> 7) * 0x11d; if (b >> i & 1) out ^= a; } return out; };
  let poly = [1];
  for (let i = 0, root = 1; i < EC; i++, root = times(root, 2)) poly = [...poly, 0].map((value, j) => value ^ (j ? times(poly[j - 1], root) : 0));
  const out: number[] = Array(EC).fill(0);
  for (const byte of block) {
    const factor = byte ^ out.shift()!;
    out.push(0);
    for (let i = 0; i < EC; i++) out[i] ^= times(poly[i + 1], factor);
  }
  return out;
}
