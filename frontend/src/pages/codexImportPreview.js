import { useCallback, useEffect, useState } from 'react';
import { projectsApi } from '../api/projects.js';
import { tx } from '../i18n/tx.js';

// “从 Codex 导入”的只读可用性：GET 预览只读取 Codex 工作区记录，不创建项目、不开启自动执行。
// loading 期间先不显示按钮，避免闪现；预览接口本身失败（旧后端 / 网络）时退回始终显示，点击后给出明确结果。
export function codexImportVisible(state) {
  if (state.status === 'error') return true;
  if (state.status !== 'ready') return false;
  const preview = state.preview;
  return Boolean(preview?.available) && (preview.summary.new + preview.summary.existing) > 0;
}

export function codexImportNote(state) {
  const summary = state.status === 'ready' && state.preview?.available ? state.preview.summary : null;
  if (!summary) return tx('s.codexImportPreview.1');
  const found = summary.new > 0 ? tx('s.codexImportPreview.2', { new: summary.new }) : tx('s.codexImportPreview.3');
  return summary.enable_auto_run > 0
    ? tx('s.codexImportPreview.4', { found, enable_auto_run: summary.enable_auto_run })
    : tx('s.codexImportPreview.5', { found });
}

export function useCodexImportPreview() {
  const [state, setState] = useState({ status: 'loading', preview: null });
  const refresh = useCallback(async () => {
    try {
      setState({ status: 'ready', preview: await projectsApi.previewCodexImport() });
    } catch {
      setState({ status: 'error', preview: null });
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  return [state, refresh];
}
