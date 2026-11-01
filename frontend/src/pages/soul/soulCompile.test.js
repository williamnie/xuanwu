import assert from 'node:assert/strict';
import test from 'node:test';
import { compileSoul, soulLength, soulTriageSectionStatus, soulTriageSummary } from './soulCompile.js';

// 与后端 pi/soul/soul.test.ts 同样的用例：两边规则必须一致，草稿预览才可信。
const TEMPLATE = `# Soul
<!-- 注释 -->

## 它是谁
- 名字：玄武
- 口吻：短句；拿不准就直说拿不准

## 关于我
- （职业）

## 我在意的
- （什么事要第一时间告诉我）
`;

test('compiles away comments, placeholder lines and empty sections', () => {
  assert.equal(compileSoul(TEMPLATE), '# Soul\n\n## 它是谁\n- 名字：玄武\n- 口吻：短句；拿不准就直说拿不准');
  assert.equal(compileSoul('# Soul\n## 关于我\n- （职业）\n'), '');
  assert.equal(compileSoul('## 关于我\r\n- 做数据平台（离线数仓）\r\n- (placeholder)'), '## 关于我\n- 做数据平台（离线数仓）');
});

test('triage summary keeps only 关于我 and 我在意的, case and space insensitive, capped at 800', () => {
  const filled = '## 它是谁\n- 名字：阿青\n##  关 于 我\n- 写代码\n## 我在意的\n- 线上故障\n## 做事偏好\n- 客气';
  assert.equal(soulTriageSummary(filled), '### 关于我\n- 写代码\n### 我在意的\n- 线上故障');
  assert.equal(soulTriageSummary(TEMPLATE), '');
  const long = soulTriageSummary(`## 关于我\n- ${'长'.repeat(2000)}`);
  assert.equal([...long].length, 800);
  assert.ok(long.endsWith('…'));
});

test('reports renamed triage headings and counts characters by code point', () => {
  assert.deepEqual(soulTriageSectionStatus('## 关于本人\n- x\n## 我在意的\n- y'), [
    { title: '关于我', found: false },
    { title: '我在意的', found: true },
  ]);
  assert.equal(soulLength('😀字'), 2);
});
