import { inboxItemsApi } from '../../api/inboxItems.js';
import { message } from '../../store/toastStore.js';
import { tx } from '../../i18n/tx.js';

/**
 * 从待我处理的卡片建了任务后，把原卡关掉，免得同一件事留两份：
 * - 待办：记为完成；
 * - triage issue 提案：记为"改了再建"（不算驳回；项目改了会记成分拣标注）。
 * 关卡失败只提示，不影响已经建好的任务。
 */
export async function closeInboxSourceAfterCreate(source, work) {
  if (!source || !work?.id) return;
  try {
    if (source.kind === 'todo' && source.attention_item_id) await inboxItemsApi.completeTodo(source.attention_item_id);
    else if (source.kind === 'triage_issue' && source.proposal_id) {
      await inboxItemsApi.closeAsEdited(source.proposal_id, { projectId: work.owner?.project_id || work.project_id || '', workId: String(work.id) });
    }
  } catch (error) {
    message.error(tx('s.command-center.inboxCreateSource.2', { value: error?.message || tx('s.command-center.inboxCreateSource.1') }));
  }
}
