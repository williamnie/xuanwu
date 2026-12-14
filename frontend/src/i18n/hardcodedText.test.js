import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// 界面文案只能写在 i18n 词表里；源码里剩下的中文只允许是匹配后端数据的正则/常量和语言自称。
// 新增中文文案请用 tx('键') 并在 zh-CN / en-US 词表里各加一条。
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
const ALLOWED = [
  ['utils/codeAgents.js', "endsWith('（本机配置）')"],
  ['utils/codeAgents.js', "endsWith('（内置）')"],
  ['utils/codeAgents.js', "lastIndexOf('（')"],
  ['components/brandState.js', '验证|守护|门禁'],
  ['pages/piChatPresentation.js', "'新建对话'"],
  ['pages/soul/soulCompile.js', 'PLACEHOLDER_LINE'],
  ['pages/soul/soulCompile.js', 'SECTION_ALIASES = '],
  ['pages/command-center/taskRequestsModel.js', '/expired|过期/i'],
  ['pages/command-center/taskRequestsModel.js', '已.*处理'],
  ['pages/messages/messagesModel.js', '[:：]'],
  ['pages/messages/messagesModel.js', '`群聊 …'],
  ['pages/onboarding/PersonalOnboarding.jsx', "'English' : '中文'"],
  ['pages/memory/memoryImportModel.js', "startsWith('历史任务')"],
  ['pages/memory/memorySections.js', "'用户画像': tx("],
  ['pages/memory/memorySections.js', "'通用技巧': tx("],
  ['pages/memory/memorySections.js', "'教训': tx("],
  ['pages/memory/memorySections.js', "'项目': tx("],
  ['pages/memory/memorySections.js', "'笔记': tx("],
  ['pages/skills/SkillImportCandidate.jsx', '个脚本|includes?'],
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ''))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

test('frontend source keeps user-facing Chinese in the i18n catalogs', () => {
  const root = new URL('../', import.meta.url);
  const offenders = readdirSync(root, { recursive: true })
    .filter(file => /\.(jsx?|mjs)$/.test(file) && !/\.test\./.test(file) && !file.startsWith('i18n/'))
    .flatMap(file => stripComments(readFileSync(new URL(file, root), 'utf8')).split('\n')
      .map((line, index) => ({ file, line, number: index + 1 }))
      .filter(({ line }) => CJK.test(line) && !ALLOWED.some(([allowedFile, marker]) => allowedFile === file && line.includes(marker)))
      .map(({ line, number }) => `${file}:${number}: ${line.trim()}`));
  assert.deepEqual(offenders, []);
});
