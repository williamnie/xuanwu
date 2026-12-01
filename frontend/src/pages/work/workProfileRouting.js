import { tx } from '../../i18n/tx.js';
export const LAST_TASK_PROJECT_KEY = 'xuanwu-last-task-project';

// 新建时项目取：打开时的上下文项目 → 上次使用的项目 → 第一个项目；编辑时始终沿用任务原项目。
export function editorDraft(work, projects, { initialProject = '', lastProject = '' } = {}) {
  const known = id => Boolean(id) && projects.some(project => project.id === id);
  // 新建时的预填（如来自 Inbox 的 triage issue）可以带 project_id 与 status: 'todo'（创建后入队）。
  const projectId = work?.owner?.project_id
    || (known(work?.project_id) ? work.project_id : '')
    || (known(initialProject) ? initialProject : known(lastProject) ? lastProject : projects[0]?.id || '');
  return {
    agent_profile_id: work?.agent_profile_id || '',
    goal: work?.goal || '',
    project_id: projectId,
    status: work?.status === 'todo' ? 'todo' : 'triage',
    title: work?.title || '',
  };
}

export function profilePreviewText(preview) {
  const tool = preview.provider || tx('s.work.workProfileRouting.1');
  const model = preview.model || tx('s.work.workProfileRouting.2');
  const source = preview.source === 'work' ? tx('s.work.workProfileRouting.3') : preview.source === 'project_default' ? tx('s.work.workProfileRouting.4') : tx('s.work.workProfileRouting.5');
  return tx('s.work.workProfileRouting.6', { tool, model, source });
}

export function effectiveProfilePreview(explicitProfileId, project, profiles) {
  const explicit = profiles.find(profile => profile.id === explicitProfileId);
  if (explicit) return { ...explicit, source: 'work' };
  const inherited = profiles.find(profile => profile.id === project?.default_agent_profile_id);
  if (inherited) return { ...inherited, source: 'project_default' };
  return {
    id: '',
    model: project?.model || '',
    name: '',
    provider: project?.provider || '',
    source: 'project_provider',
  };
}

const PROFILE_SOURCE_LABELS = {
  project_default: tx('s.work.workProfileRouting.7'),
  project_provider: tx('s.work.workProfileRouting.8'),
  strategy: tx('s.work.workProfileRouting.9'),
  work: tx('s.work.workProfileRouting.10'),
};

export function workProfileSummary(work, latestRun) {
  const effective = work?.effective_agent_profile || {};
  const source = effective.source || 'project_provider';
  return {
    selection: work?.agent_profile_id || tx('s.work.workProfileRouting.11'),
    effectiveProfile: effective.name || effective.id || tx('s.work.workProfileRouting.12'),
    effectiveProvider: work?.effective_provider || effective.provider || 'unknown',
    effectiveModel: effective.model || tx('s.work.workProfileRouting.13'),
    source,
    sourceLabel: PROFILE_SOURCE_LABELS[source] || source,
    runProvider: latestRun?.provider || tx('s.work.workProfileRouting.14'),
  };
}
