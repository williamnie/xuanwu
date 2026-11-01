// 与后端 backend-ts/src/pi/soul/soul.ts 同一套规则，只用于草稿的实时预览；
// 保存后的“Pi 实际看到的”以后端返回的 compiled / triage_summary 为准。
export const SOUL_MAX_CHARS = 10000;
export const SOUL_TRIAGE_SUMMARY_MAX_CHARS = 800;
export const SOUL_TRIAGE_SECTIONS = ['关于我', '我在意的'];

const HEADING = /^(#{1,6})\s+(.*)$/;
const PLACEHOLDER_LINE = /^\s*[-*]?\s*[（(][^）)]*[）)]\s*$/;

export function soulLength(content) {
  return [...String(content || '')].length;
}

export function compileSoul(content) {
  const lines = String(content || '')
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter(line => !PLACEHOLDER_LINE.test(line));
  const kept = [];
  lines.forEach((line, index) => {
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1].length;
      let hasBody = false;
      for (const next of lines.slice(index + 1)) {
        const nextHeading = HEADING.exec(next);
        if (nextHeading && nextHeading[1].length <= level) break;
        if (next.trim() !== '' && !nextHeading) {
          hasBody = true;
          break;
        }
      }
      if (!hasBody) return;
    }
    kept.push(line);
  });
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const headingKey = title => title.replace(/\s+/g, '').toLowerCase();

function level2Sections(text) {
  const sections = [];
  let current = null;
  for (const line of text.split('\n')) {
    const heading = HEADING.exec(line);
    if (heading && heading[1].length <= 2) {
      current = heading[1].length === 2 ? { title: heading[2].trim(), body: [] } : null;
      if (current) sections.push(current);
      continue;
    }
    current?.body.push(line);
  }
  return sections;
}

export function soulTriageSummary(content, maxChars = SOUL_TRIAGE_SUMMARY_MAX_CHARS) {
  const sections = level2Sections(compileSoul(content));
  const parts = SOUL_TRIAGE_SECTIONS.flatMap(wanted => {
    const body = sections.find(item => headingKey(item.title) === headingKey(wanted))?.body.join('\n').trim() || '';
    return body ? [`### ${wanted}\n${body}`] : [];
  });
  const chars = [...parts.join('\n')];
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

export function soulTriageSectionStatus(content) {
  const raw = level2Sections(String(content || '').replace(/<!--[\s\S]*?-->/g, ''));
  return SOUL_TRIAGE_SECTIONS.map(title => ({ title, found: raw.some(item => headingKey(item.title) === headingKey(title)) }));
}
