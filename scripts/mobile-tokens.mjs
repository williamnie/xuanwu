#!/usr/bin/env node
/**
 * 由 docs/design/mobile-app/tokens.json 生成玄武 App 的两份令牌（ADR-XW-0099 第 5 节）：
 *   - docs/design/mobile-app/mobile-tokens.css（设计稿与网页预览）
 *   - mobile/lib/design/tokens.g.dart（Flutter App）
 *
 *   node scripts/mobile-tokens.mjs          # 写文件
 *   node scripts/mobile-tokens.mjs --check  # 只比较，不一致时退出码 1
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const TOKENS_PATH = join(root, 'docs/design/mobile-app/tokens.json');
export const CSS_PATH = join(root, 'docs/design/mobile-app/mobile-tokens.css');
export const DART_PATH = join(root, 'mobile/lib/design/tokens.g.dart');

const kebab = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export function parseColor(value) {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return { r: parseInt(hex[1].slice(0, 2), 16), g: parseInt(hex[1].slice(2, 4), 16), b: parseInt(hex[1].slice(4, 6), 16), a: 1 };
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(value);
  if (rgba) return { r: +rgba[1], g: +rgba[2], b: +rgba[3], a: +rgba[4] };
  throw new Error(`unsupported color ${value}`);
}

function dartColor(value) {
  const { r, g, b, a } = parseColor(value);
  const hex = [Math.round(a * 255), r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `Color(0x${hex})`;
}

export function renderCss(tokens) {
  const lines = [
    '/* 生成文件，勿手改：来源 docs/design/mobile-app/tokens.json，运行 node scripts/mobile-tokens.mjs。',
    '   玄武 App「玄夜 · 萤火」令牌（ADR-XW-0099 第 5 节），与桌面端 docs/design-system/tokens.css 相互独立。',
    '   夜（默认）为 :root；晨为 [data-theme="day"]。 */',
    '',
    ':root {',
    '  color-scheme: dark;',
    `  --m-font: ${tokens.font.cssSansStack};`,
    `  --m-font-mono: ${tokens.font.cssMonoStack};`,
  ];
  for (const [k, v] of Object.entries(tokens.text)) lines.push(`  --m-text-${kebab(k)}: ${v}px;`);
  for (const [k, v] of Object.entries(tokens.radius)) lines.push(`  --m-radius-${kebab(k)}: ${v}px;`);
  for (const [k, v] of Object.entries(tokens.size)) lines.push(`  --m-size-${kebab(k)}: ${v}px;`);
  for (const [k, v] of Object.entries(tokens.space)) lines.push(`  --m-space-${kebab(k)}: ${v}px;`);
  for (const [k, v] of Object.entries(tokens.motion.durationMs)) lines.push(`  --m-motion-${kebab(k)}: ${v}ms;`);
  for (const [k, v] of Object.entries(tokens.motion.curve)) lines.push(`  --m-motion-${kebab(k)}-curve: cubic-bezier(${v.join(', ')});`);
  for (const [k, v] of Object.entries(tokens.swipe)) lines.push(`  --m-swipe-${kebab(k)}: ${v};`);
  const colorBlock = (palette) => Object.entries(palette).map(([k, v]) => `  --m-${kebab(k)}: ${v};`);
  lines.push(...colorBlock(tokens.color.night));
  lines.push(`  --m-shadow-card: 0 ${tokens.shadow.y}px ${tokens.shadow.blur}px var(--m-shadow);`);
  lines.push('}', '', '[data-theme="day"] {', '  color-scheme: light;');
  lines.push(...colorBlock(tokens.color.day));
  lines.push('}', '');
  return lines.join('\n');
}

export function renderDart(tokens) {
  const names = Object.keys(tokens.color.night);
  const missing = names.filter((n) => !(n in tokens.color.day));
  if (missing.length) throw new Error(`day palette missing ${missing.join(', ')}`);
  const num = (v) => (Number.isInteger(v) ? `${v}.0` : `${v}`);
  const group = (title, cls, values) => [
    `/// ${title}`,
    `abstract final class ${cls} {`,
    ...Object.entries(values).map(([k, v]) => `  static const double ${k} = ${num(v)};`),
    '}',
    '',
  ];
  const palette = (name, values) => [
    `  static const ${name} = XwPalette(`,
    ...names.map((n) => `    ${n}: ${dartColor(values[n])},`),
    '  );',
  ];
  return [
    '// 生成文件，勿手改：来源 docs/design/mobile-app/tokens.json，运行 node scripts/mobile-tokens.mjs。',
    '// ignore_for_file: public_member_api_docs',
    '',
    "import 'package:flutter/animation.dart';",
    '',
    'abstract final class XwFonts {',
    `  static const String sans = '${tokens.font.sans}';`,
    `  static const String mono = '${tokens.font.mono}';`,
    '}',
    '',
    ...group('字阶（逻辑像素）', 'XwText', tokens.text),
    ...group('圆角', 'XwRadius', tokens.radius),
    ...group('控件尺寸', 'XwSize', tokens.size),
    ...group('间距', 'XwSpace', tokens.space),
    ...group('卡片阴影', 'XwShadow', tokens.shadow),
    '/// 队列卡片动效。',
    'abstract final class XwMotion {',
    ...Object.entries(tokens.motion.durationMs).map(([k, v]) => `  static const ${k} = Duration(milliseconds: ${v});`),
    ...Object.entries(tokens.motion.curve).map(([k, v]) => `  static const ${k}Curve = Cubic(${v.map(num).join(', ')});`),
    '}',
    '',
    ...group('队列卡片手势与弹簧', 'XwSwipe', tokens.swipe),
    '/// 一套主题的全部颜色。',
    'class XwPalette {',
    '  const XwPalette({',
    ...names.map((n) => `    required this.${n},`),
    '  });',
    '',
    ...names.map((n) => `  final Color ${n};`),
    '',
    ...palette('night', tokens.color.night),
    '',
    ...palette('day', tokens.color.day),
    '}',
    '',
  ].join('\n');
}

export function render() {
  const tokens = JSON.parse(readFileSync(TOKENS_PATH, 'utf8'));
  return { css: renderCss(tokens), dart: renderDart(tokens) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { css, dart } = render();
  if (process.argv.includes('--check')) {
    const stale = [[CSS_PATH, css], [DART_PATH, dart]].filter(([path, text]) => {
      try { return readFileSync(path, 'utf8') !== text; } catch { return true; }
    });
    if (stale.length) {
      console.error(`stale: ${stale.map(([p]) => p).join(', ')}; run node scripts/mobile-tokens.mjs`);
      process.exit(1);
    }
  } else {
    writeFileSync(CSS_PATH, css);
    writeFileSync(DART_PATH, dart);
    console.log(`wrote ${CSS_PATH}\nwrote ${DART_PATH}`);
  }
}
