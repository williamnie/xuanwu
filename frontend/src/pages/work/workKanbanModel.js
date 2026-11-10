import { issueIdFromWorkId } from '../workBoardModel.js';

export function mergeWorks(current, incoming) {
  const merged = new Map(current.map(work => [work.id, work]));
  incoming.forEach(work => merged.set(work.id, work));
  return [...merged.values()];
}

export function normalizeLanePage(response, fallbackPageSize, loadState = 'loaded') {
  return {
    hasMore: Boolean(response?.has_more ?? (Number(response?.page || 1) < Number(response?.total_pages || 0))),
    loadState,
    nextCursor: String(response?.next_cursor || ''),
    page: Number(response?.page || 1),
    pageSize: Number(response?.page_size || fallbackPageSize || 20),
    total: response?.total === undefined ? undefined : Number(response.total),
    totalPages: Number(response?.total_pages || 0),
  };
}

// 新第一页覆盖其时间范围；用户已经翻出的更早条目及其末尾游标继续有效。
export function refreshWorkPage(previous, response, pageSize) {
  const head = { ...normalizeLanePage(response, pageSize), items: response?.items || [] };
  if (!(previous?.page > 1) || !head.hasMore) return head;
  const ids = new Set(head.items.map(work => work.id));
  const boundary = head.items.at(-1);
  const older = previous.items.filter(work => {
    if (ids.has(work.id)) return false;
    if (!boundary?.updated_at || !work.updated_at) return true;
    return work.updated_at < boundary.updated_at || (work.updated_at === boundary.updated_at
      && issueIdFromWorkId(work.id) < issueIdFromWorkId(boundary.id));
  });
  return { ...head, items: [...head.items, ...older], page: previous.page, nextCursor: previous.nextCursor, hasMore: previous.hasMore };
}

// 游标请求的 page 字段由服务端按 1 回传，客户端单独记录实际已加载的页数。
export function appendWorkPage(previous, response) {
  return {
    ...normalizeLanePage(response, previous.pageSize), page: previous.page + 1,
    items: mergeWorks(previous.items, response?.items || []),
  };
}
