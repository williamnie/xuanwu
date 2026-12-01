import { readFileSync } from 'node:fs';
import { translate } from '../src/i18n/translations.js';

// 源码合同测试按中文文案断言：读源码时把 tx('键') 还原成默认语言（简体中文）的原文，
// 这样文案抽进 i18n 词表后，测试仍然锁住"界面上写的是什么"。非源码文件原样返回。
export function readLocalizedSource(file, encoding = 'utf8') {
  const source = readFileSync(file, encoding);
  return typeof source === 'string' ? inlineTranslations(source) : source;
}

export function inlineTranslations(source) {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const at = source.indexOf("tx('", index);
    if (at < 0 || /[\w$.]/.test(source[at - 1] || '')) {
      if (at < 0) { out += source.slice(index); break; }
      out += source.slice(index, at + 4);
      index = at + 4;
      continue;
    }
    const keyEnd = source.indexOf("'", at + 4);
    const key = source.slice(at + 4, keyEnd);
    let cursor = keyEnd + 1;
    let vars = null;
    if (source.startsWith(', {', cursor)) {
      const objectStart = cursor + 2;
      const objectEnd = matching(source, objectStart);
      vars = splitTopLevel(source.slice(objectStart + 1, objectEnd)).map(part => {
        const colon = topLevelColon(part);
        return colon < 0 ? [part.trim(), part.trim()] : [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
      });
      cursor = objectEnd + 1;
    }
    if (source[cursor] !== ')') { out += source.slice(index, at + 4); index = at + 4; continue; }
    const template = translate('zh-CN', key);
    let start = at;
    let end = cursor + 1;
    let replacement;
    if (vars) {
      const values = Object.fromEntries(vars);
      replacement = '`' + template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) => '${' + (values[name] ?? name) + '}') + '`';
    } else replacement = `'${template}'`;
    // JSX 子节点 {tx('k')} 还原成纯文本，属性 ={tx('k')} 还原成 ="文本"。
    if (source[start - 1] === '{' && source[end] === '}') {
      if (source[start - 2] === '=' && !vars) { replacement = `"${template}"`; }
      else if (source[start - 2] !== '=' && !vars) { replacement = template; }
      else replacement = `{${replacement}}`;
      start -= 1;
      end += 1;
    }
    out += source.slice(index, start) + replacement;
    index = end;
  }
  return out;
}

function matching(text, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const stack = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipString(text, i); continue; }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) { stack.pop(); if (!stack.length) return i; }
  }
  return text.length - 1;
}

function skipString(text, start) {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (quote === '`' && text[i] === '$' && text[i + 1] === '{') { i = matching(text, i + 1); continue; }
    if (text[i] === quote) return i;
  }
  return text.length;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipString(text, i); continue; }
    if ('{(['.includes(ch)) depth++;
    else if ('})]'.includes(ch)) depth--;
    else if (ch === ',' && depth === 0) { parts.push(text.slice(last, i)); last = i + 1; }
  }
  parts.push(text.slice(last));
  return parts.filter(part => part.trim());
}

function topLevelColon(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') { i = skipString(text, i); continue; }
    if ('{(['.includes(ch)) depth++;
    else if ('})]'.includes(ch)) depth--;
    else if (ch === '?' ) return -1;
    else if (ch === ':' && depth === 0) return i;
  }
  return -1;
}
