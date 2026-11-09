#!/usr/bin/env node
/**
 * Render the approved B2 SVG sources without changing their geometry or colors.
 * See docs/design/mobile-app/README.md. Resvg lives outside the repository.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('../', import.meta.url));
const brand = 'docs/design/mobile-app/brand';
const res = 'mobile/android/app/src/main/res';
const check = process.argv.includes('--check');
const require = createRequire(import.meta.url);
let Resvg;
try {
  ({ Resvg } = require(process.env.XUANWU_RESVG_MODULE || '@resvg/resvg-js'));
} catch {
  throw new Error('Install @resvg/resvg-js@2.6.2 outside the repo and set XUANWU_RESVG_MODULE to its absolute module directory; see the design README.');
}

const sources = Object.fromEntries(await Promise.all(
  ['icon-foreground', 'icon-background', 'icon-full', 'icon-monochrome', 'notification']
    .map(async name => [name, await readFile(resolve(root, brand, `${name}.svg`), 'utf8')]),
));
let count = 0;
async function output(path, data) {
  const target = resolve(root, path);
  const bytes = Buffer.from(data);
  if (check) {
    const actual = await readFile(target).catch(() => Buffer.alloc(0));
    if (!actual.equals(bytes)) throw new Error(`${path} is stale; rerun scripts/mobile-brand-assets.mjs`);
  } else {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  count++;
}

function attributes(text) {
  return Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
}
function color(value = '#000') {
  if (value === 'none') return '#00000000';
  if (/^#[\da-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map(c => c + c).join('')}`;
  if (/^#[\da-f]{6}$/i.test(value)) return value;
  throw new Error(`Unsupported SVG color ${value}`);
}
const escapeXml = text => String(text).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

// This deliberately supports only the approved source primitives, failing on
// new features instead of silently dropping filters, opacity or transforms.
function vector(svg, dp) {
  const cleaned = svg.replace(/<!--[\s\S]*?-->/g, '');
  const svgAttributes = attributes(cleaned.match(/<svg\b([^>]*)>/)?.[1] ?? '');
  const [x, y, width, height] = svgAttributes.viewBox.split(/\s+/).map(Number);
  if (![x, y, width, height].every(Number.isFinite)) throw new Error('Invalid SVG viewBox');
  const paths = [];
  const children = cleaned.replace(/<svg\b[^>]*>|<\/svg>/g, '');
  let unmatched = children;
  for (const match of children.matchAll(/<(path|circle|rect)\b([^>]*?)\/>/g)) {
    const [, kind, raw] = match;
    const a = attributes(raw);
    const supported = new Set(['d', 'cx', 'cy', 'r', 'x', 'y', 'width', 'height', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linejoin', 'stroke-linecap']);
    for (const name of Object.keys(a)) if (!supported.has(name)) throw new Error(`Unsupported SVG attribute ${name}`);
    let path = a.d;
    if (kind === 'circle') {
      const cx = Number(a.cx), cy = Number(a.cy), r = Number(a.r);
      path = `M${cx-r},${cy} A${r},${r} 0,1 0 ${cx+r},${cy} A${r},${r} 0,1 0 ${cx-r},${cy} Z`;
    }
    if (kind === 'rect') path = `M${a.x || 0},${a.y || 0} h${a.width} v${a.height} h-${a.width} Z`;
    const fields = { pathData: path, fillColor: color(a.fill) };
    if (a['fill-opacity']) fields.fillAlpha = a['fill-opacity'];
    if (a.stroke) {
      fields.strokeColor = color(a.stroke);
      fields.strokeWidth = a['stroke-width'];
      if (a['stroke-opacity']) fields.strokeAlpha = a['stroke-opacity'];
      if (a['stroke-linejoin']) fields.strokeLineJoin = a['stroke-linejoin'];
      if (a['stroke-linecap']) fields.strokeLineCap = a['stroke-linecap'];
    }
    paths.push(`    <path ${Object.entries(fields).map(([key, value]) => `android:${key}="${escapeXml(value)}"`).join('\n        ')} />`);
    unmatched = unmatched.replace(match[0], '');
  }
  if (unmatched.trim()) throw new Error('Unsupported SVG content');
  const content = paths.join('\n');
  // SVG viewBox may start away from zero (the notification is cropped to 66).
  const translated = x || y ? `    <group android:translateX="${-x}" android:translateY="${-y}">\n${content}\n    </group>` : content;
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated from the approved B2 SVG by scripts/mobile-brand-assets.mjs. -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="${dp}dp" android:height="${dp}dp"\n    android:viewportWidth="${width}" android:viewportHeight="${height}">\n${translated}\n</vector>\n`;
}

for (const [name, source] of [
  ['ic_launcher_foreground', 'icon-foreground'],
  ['ic_launcher_background', 'icon-background'],
  ['ic_launcher_monochrome', 'icon-monochrome'],
  ['ic_stat_xuanwu', 'notification'],
]) await output(`${res}/drawable/${name}.xml`, vector(sources[source], source === 'notification' ? 24 : 108));

const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/mobile-brand-assets.mjs. -->
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
`;
for (const name of ['ic_launcher', 'ic_launcher_round']) await output(`${res}/mipmap-anydpi-v26/${name}.xml`, adaptive);

const innerSvg = svg => svg.replace(/<svg\b[^>]*>|<\/svg>/g, '');
function render(svg, width) {
  return new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();
}
const round = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><clipPath id="round"><circle cx="54" cy="54" r="54"/></clipPath></defs><g clip-path="url(#round)">${innerSvg(sources['icon-full'])}</g></svg>`;
for (const [density, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  await output(`${res}/mipmap-${density}/ic_launcher.png`, render(sources['icon-full'], size));
  await output(`${res}/mipmap-${density}/ic_launcher_round.png`, render(round, size));
}
await output(`${brand}/icon-store-512.png`, render(sources['icon-full'], 512));
await output('frontend/public/favicon.svg', sources['icon-full']);

// Unmasked adaptive layers are 108dp × 4, status icon is 24dp × 4.
for (const [name, source, size] of [
  ['launcher-composite-xxxhdpi', 'icon-full', 432],
  ['launcher-foreground-xxxhdpi', 'icon-foreground', 432],
  ['launcher-monochrome-xxxhdpi', 'icon-monochrome', 432],
  ['notification-xxxhdpi', 'notification', 96],
]) await output(`${brand}/previews/${name}.png`, render(sources[source], size));
const background = attributes(sources['icon-background'].match(/<rect\b([^>]*)/)?.[1] ?? '').fill;
const notificationPreview = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="21 21 66 66"><rect x="21" y="21" width="66" height="66" fill="${background}"/>${innerSvg(sources.notification)}</svg>`;
await output(`${brand}/previews/notification-on-dark-xxxhdpi.png`, render(notificationPreview, 96));
const white = attributes(sources.notification.match(/<path\b([^>]*)/)?.[1] ?? '').stroke;
const monochromePreview = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><rect width="108" height="108" fill="${white}"/>${innerSvg(sources['icon-monochrome'])}</svg>`;
await output(`${brand}/previews/launcher-monochrome-on-light-xxxhdpi.png`, render(monochromePreview, 432));
console.log(`${check ? 'Verified' : 'Generated'} ${count} B2 brand assets.`);
