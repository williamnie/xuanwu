import { useCallback, useEffect, useMemo, useState } from 'react';
import { projectReferenceContext } from '../../components/editor/projectReferenceContext.js';
import { projectsApi } from '../../api/projects.js';
import { buildSessionComposerSuggestions } from '../sessions/sessionComposerAssist.js';
import { addSessionReference, buildReferenceDetails, removeSessionReference } from '../sessions/sessionReferences.js';
import { tx } from '../../i18n/tx.js';

// 只为远程任务启用引用；结果和附件均绑定项目，切换项目不能带入旧路径。
export default function useWorkFileReferences(project) {
  const projectId = project?.id || '';
  const remote = Boolean(project?.node_id || project?.cwd?.startsWith('node://'));
  const [attached, setAttached] = useState(null);
  const [result, setResult] = useState(null);
  const [cursor, setCursor] = useState(null);
  const onContextChange = useCallback(context => {
    const search = projectReferenceContext(context);
    const query = search?.type === 'file' ? search.query : null;
    setCursor(current => current?.projectId === projectId && current.query === query ? current : { projectId, query });
  }, [projectId]);
  const query = remote && cursor?.projectId === projectId ? cursor.query : null;
  const key = JSON.stringify([projectId, query]);
  const references = remote && attached?.projectId === projectId ? attached.items : [];
  useEffect(() => {
    if (!remote || query === null) return undefined;
    let active = true;
    const timer = window.setTimeout(() => {
      projectsApi.searchProjectReferences(projectId, { type: 'file', query, limit: 40 })
        .then(value => { if (active) setResult({ key, files: value?.files || [], error: '' }); })
        .catch(error => { if (active) setResult({ key, files: [], error: error.message || tx('s.work.useWorkFileReferences.1') }); });
    }, 120);
    return () => { active = false; window.clearTimeout(timer); };
  }, [remote, projectId, query, key]);
  const current = remote && query !== null && result?.key === key ? result : null;
  const suggestions = useMemo(() => buildSessionComposerSuggestions({ pathReferences: { files: current?.files || [] } })
    .filter(item => item.reference?.type === 'file'), [current]);
  return {
    references,
    suggestions,
    details: buildReferenceDetails(references),
    error: current?.error || '',
    onContextChange: remote ? onContextChange : undefined,
    attach: reference => setAttached(state => ({ projectId,
      items: addSessionReference(state?.projectId === projectId ? state.items : [], reference) })),
    remove: key => setAttached(state => ({ projectId,
      items: removeSessionReference(state?.projectId === projectId ? state.items : [], key) })),
    clear: () => setAttached(null),
  };
}
