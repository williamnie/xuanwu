import { expect, test } from 'bun:test';
import { displayAgentText } from './agentOutcome.js';

test('translates only a final assistant outcome and preserves its reason', () => {
  expect(displayAgentText('验证通过。\r\nRUNNER_OUTCOME: completed\r\n')).toBe('验证通过。\n\n执行完成');
  expect(displayAgentText('RUNNER_OUTCOME: needs_user | 请补充文件')).toBe('需要你处理：请补充文件');
  expect(displayAgentText('RUNNER_OUTCOME: failed | timeout', 'en-US')).toBe('Execution failed: timeout');
  for (const text of [
    'RUNNER_OUTCOME: completed\n后面是说明',
    '示例\n    RUNNER_OUTCOME: completed',
    '```text\nRUNNER_OUTCOME: completed',
    '~~~text\nRUNNER_OUTCOME: completed\n~~~',
    '````\n```\nRUNNER_OUTCOME: completed',
    'RUNNER_OUTCOME: unknown',
  ]) expect(displayAgentText(text)).toBe(text);
});
