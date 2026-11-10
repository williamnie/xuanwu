import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import EngineeringCard from './EngineeringCard.jsx';
import { closedLine, digestSentence, engineeringView, handledCount, handledLine } from './engineeringCardModel.js';

// personal-agent-experience 5.1：工程活卡片与顶部汇报。全部为构造数据。
const INBOX = {
  kind: 'engineering', issue_id: 1031, work_id: 'xw:work:issues:1031', title: '把 ai-photo 分支部署到 dev',
  plan: '按 ./deploy.sh dev 部署，再打开 /tools/ai-photo 检查', project_id: 'acme-web', project_name: 'acme-web',
  project_summary: '官网前端；人：甲（落地页）', project_confidence: 0.9, reason: '分支在 acme-web 仓库里', sender: '甲',
  sent_at: '2026-11-05T14:50:00.000Z', chat: { id: 3, label: '甲', source: 'dingtalk' }, quote: '你那边直接上 dev 就行',
};

test('engineering card says who asked, what Pi already did and why this project; all actions are secondary', () => {
  const html = renderToStaticMarkup(<EngineeringCard inbox={INBOX} navigateTo={() => {}} />);
  for (const text of ['工程活 · 甲 · 甲 ·', 'acme-web', '你那边直接上 dev 就行', '我已经建好 issue #1031：按 ./deploy.sh dev 部署',
    '为什么是 acme-web：分支在 acme-web 仓库里；名片：官网前端', '开始', '先看 issue', '项目不对', '不用做']) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain('btn-primary');
  expect(engineeringView({ ...INBOX, project_confidence: 0.4 }).why).toContain('不太确定');
});

test('digest sentence and the handled-for-you line', () => {
  const digest = {
    window_start: new Date(Date.now() - 24 * 3_600_000).toISOString(), new_messages: 48, chats: 9, triaging: 1,
    handled: { ignored: 12, remembered: 0, auto_done: 1, replied_by_you: 2 },
  };
  expect(digestSentence(digest, 3)).toBe('最近 24 小时收到 48 条消息，3 件收件事项需要你，其余的我处理了。还有 1 段对话在分拣。');
  expect(digestSentence({ ...digest, new_messages: 0, triaging: 0 }, 0)).toBe('最近 24 小时没有新消息，收件箱暂无待处理事项。');
  expect(handledLine(digest)).toBe('12 条闲聊没管 · 1 件自动做了（含建好的 issue） · 2 件你已经回过了，草稿我收起来了');
  expect(handledCount(digest)).toBe(15);
});

test('closed because you said it was done: listed with the reason', () => {
  expect(handledLine({ handled: { closed_by_reply: 2 } })).toBe('2 件你说办完了，我关掉了');
  expect(closedLine({ why: '你说"部署好了"', items: [{ title: '把页面部署到 dev' }] })).toBe('把页面部署到 dev（你说"部署好了"）');
});
