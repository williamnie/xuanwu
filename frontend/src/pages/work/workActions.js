import { workApi } from '../../api/work.js';
import { issueIdFromWorkId, workDropOperation } from '../workBoardModel.js';
import { tx } from '../../i18n/tx.js';

// 列表行的显式操作与看板拖拽是同一张表：每个动作都落到 workDropOperation 允许的目标状态，
// 走同一组受门禁保护的 Issue 接口；不新增任何看板做不到的状态迁移。
const ROW_ACTIONS = {
  triage: [
    { id: 'enqueue', label: tx('s.work.workActions.1'), target: 'in_progress', primary: true },
    { id: 'cancel', label: tx('s.work.workActions.2'), target: 'cancelled', confirm: true, danger: true },
  ],
  todo: [
    { id: 'enqueue', label: tx('s.work.workActions.3'), target: 'in_progress', primary: true },
    { id: 'back-to-triage', label: tx('s.work.workActions.4'), target: 'triage' },
    { id: 'cancel', label: tx('s.work.workActions.2'), target: 'cancelled', confirm: true, danger: true },
  ],
  in_progress: [
    { id: 'retry', label: tx('s.work.workActions.5'), target: 'todo', confirm: true },
    { id: 'cancel', label: tx('s.work.workActions.2'), target: 'cancelled', confirm: true, danger: true },
  ],
  needs_user: [
    { id: 'cancel', label: tx('s.work.workActions.2'), target: 'cancelled', confirm: true, danger: true },
  ],
  failed: [
    { id: 'retry', label: tx('s.work.workActions.6'), target: 'in_progress', primary: true },
    { id: 'back-to-triage', label: tx('s.work.workActions.4'), target: 'triage' },
    { id: 'cancel', label: tx('s.work.workActions.2'), target: 'cancelled', confirm: true, danger: true },
  ],
};

export function workRowActions(status, work = null) {
  return (ROW_ACTIONS[status] || []).filter(action => {
    const operation = workDropOperation(status, action.target, work);
    return operation !== 'blocked' && operation !== 'none';
  });
}

export async function executeWorkMove(work, targetStatus) {
  const issueId = issueIdFromWorkId(work?.id);
  if (!issueId) throw new Error(tx('s.work.workActions.7'));
  const operation = workDropOperation(work.status, targetStatus, work);
  if (operation === 'none') return { operation, status: work.status };
  if (operation === 'blocked') throw new Error(tx('s.work.workActions.8'));
  let result;
  if (operation === 'enqueue') result = await workApi.enqueueIssue(issueId);
  else if (operation === 'retry') result = await workApi.retryIssue(issueId);
  else if (operation === 'cancel') result = await workApi.cancelIssue(issueId);
  else result = await workApi.updateIssue(issueId, { status: targetStatus });
  return { operation, status: result?.status || targetStatus };
}
