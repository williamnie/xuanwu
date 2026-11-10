import assert from 'node:assert/strict';
import test from 'node:test';

import { WORK_BOARD_STATUSES, workDropOperation } from '../workBoardModel.js';
import { workAvailableActions } from '../workDetailModel.js';
import { workRowActions } from './workActions.js';

test('every list row action is a drag the board already allows', () => {
  for (const status of WORK_BOARD_STATUSES) {
    for (const action of workRowActions(status)) {
      const operation = workDropOperation(status, action.target);
      assert.notEqual(operation, 'blocked', `${status} -> ${action.target}`);
      assert.notEqual(operation, 'none', `${status} -> ${action.target}`);
    }
  }
});

test('list rows expose the same gated operations as board drags', () => {
  const operations = status => workRowActions(status).map(action => workDropOperation(status, action.target));
  assert.deepEqual(operations('triage'), ['enqueue', 'cancel']);
  assert.deepEqual(operations('todo'), ['enqueue', 'update', 'cancel']);
  assert.deepEqual(operations('in_progress'), ['retry', 'cancel']);
  assert.deepEqual(operations('needs_user'), ['cancel']);
  assert.deepEqual(operations('failed'), ['retry', 'update', 'cancel']);
  assert.deepEqual(workRowActions('done'), []);
  assert.deepEqual(workRowActions('cancelled'), []);
});

test('destructive and interrupting actions require confirmation', () => {
  for (const status of WORK_BOARD_STATUSES) {
    for (const action of workRowActions(status)) {
      if (action.target === 'cancelled' || status === 'in_progress') assert.equal(action.confirm, true, `${status}:${action.id}`);
    }
  }
});

test('explicit manual tasks keep editing, cancellation and review while automatic actions and queue lanes disappear', () => {
  for (const title of ['人工：真机操作', '人工验收：支付结果', 'Manual acceptance: review on device']) {
    assert.deepEqual(workRowActions('triage', { title }).map(action => action.id), ['cancel']);
    assert.deepEqual(workRowActions('failed', { title }).map(action => action.id), ['back-to-triage', 'cancel']);
    for (const lane of ['todo', 'in_progress']) assert.equal(workDropOperation('triage', lane, { title }), 'blocked');
    assert.equal(workAvailableActions('triage', null, { title }).start, false);
    assert.equal(workAvailableActions('triage', null, { title }).edit, true);
    assert.equal(workAvailableActions('needs_user', { owner: 'human', request: { status: 'open' } }, { title }).review, true);
  }
  assert.equal(workAvailableActions('triage', null, { title: '增加人工验收入口' }).start, true);
});
