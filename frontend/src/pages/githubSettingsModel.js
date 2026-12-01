import { tx } from '../i18n/tx.js';
export const GITHUB_OPERATIONS = [
  ['autoEnqueue', tx('s.githubSettingsModel.1'), tx('s.githubSettingsModel.2')],
  ['allowFix', tx('s.githubSettingsModel.3'), tx('s.githubSettingsModel.4')],
  ['allowPullRequest', tx('s.githubSettingsModel.5'), tx('s.githubSettingsModel.6')],
  ['closeOnMerge', tx('s.githubSettingsModel.7'), tx('s.githubSettingsModel.8')],
];
export const githubPhaseLabel = value => ({ intake: tx('s.githubSettingsModel.9'), investigate: tx('s.githubSettingsModel.10'), repair: tx('s.githubSettingsModel.11'), needs_user: tx('s.githubSettingsModel.12'), review: tx('s.githubSettingsModel.13'), resolved: tx('s.githubSettingsModel.14'), paused: tx('s.githubSettingsModel.15') })[value] || value || tx('s.githubSettingsModel.16');
export const githubConnectionLabel = value => ({
  connected: tx('s.githubSettingsModel.17'), permission_denied: tx('s.githubSettingsModel.18'),
  authentication_failed: tx('s.githubSettingsModel.19'), credential_unavailable: tx('s.githubSettingsModel.20'),
  repository_unavailable: tx('s.githubSettingsModel.21'), label_mismatch: tx('s.githubSettingsModel.22'),
  temporarily_unavailable: tx('s.githubSettingsModel.23'), connection_failed: tx('s.githubSettingsModel.24'),
})[value] || value || tx('s.githubSettingsModel.25');
export const githubApplicationLabel = value => ({ applied: tx('s.githubSettingsModel.26'), pending: tx('s.githubSettingsModel.27'), unavailable: tx('s.githubSettingsModel.28') })[value] || tx('s.githubSettingsModel.29');
export const githubIntakeLabel = value => ({ matched: tx('s.githubSettingsModel.30'), label_mismatch: tx('s.githubSettingsModel.31'), closed: tx('s.githubSettingsModel.32'), mapping_conflict: tx('s.githubSettingsModel.33'), unknown: tx('s.githubSettingsModel.34') })[value] || value;
export function newGitHubRepository(projectId = '') {
  return { repository: '', projectId, intakeLabel: 'xuanwu', autoEnqueue: false, allowFix: false, allowPullRequest: false, closeOnMerge: false, baseBranch: '', ciFailureMode: 'repair', ciFailureReason: '' };
}
export function initialGitHubSettings() {
  return { remote: null, draft: null, revision: '', busy: false, operation: '', error: '', notice: '', testResult: null, conflict: false, conflictNeedsRefresh: false, savedRevision: '', applyPending: '' };
}
export function githubDraftDirty(state) { return Boolean(state.remote && JSON.stringify(state.draft) !== JSON.stringify(state.remote.settings)); }
export function githubSettingsReducer(state, action) {
  switch (action.type) {
    case 'start': return { ...state, busy: true, operation: action.operation, error: '', notice: '' };
    case 'loaded': {
      const preserve = githubDraftDirty(state);
      return { ...state, busy: false, remote: action.remote,
        draft: preserve ? state.draft : structuredClone(action.remote.settings), revision: preserve ? state.revision : action.remote.revision,
        conflict: preserve && state.revision !== action.remote.revision, conflictNeedsRefresh: false, notice: preserve ? tx('s.githubSettingsModel.35') : '',
        savedRevision: action.remote.application?.status === 'pending' ? action.remote.revision : state.savedRevision,
        applyPending: action.remote.application?.status === 'applied' ? '' : state.applyPending };
    }
    case 'edit': return { ...state, draft: action.draft, error: '', notice: '', testResult: null };
    case 'saved': return { ...state, busy: action.keepBusy === true, remote: action.remote, draft: structuredClone(action.remote.settings), revision: action.remote.revision, savedRevision: action.remote.revision, applyPending: '', conflict: false, notice: action.keepBusy ? '' : tx('s.githubSettingsModel.36') };
    case 'applied': return { ...state, busy: false, remote: action.remote, applyPending: '', notice: tx('s.githubSettingsModel.37') };
    case 'apply-pending': return { ...state, busy: false, remote: action.remote || state.remote, applyPending: action.reason, error: '', notice: '' };
    case 'tested': return { ...state, busy: false, testResult: action.result };
    case 'error': return { ...state, busy: false, error: action.message, remote: action.remote || state.remote,
      conflict: state.conflict || action.status === 409,
      conflictNeedsRefresh: action.status === 409 ? !action.remote : state.conflictNeedsRefresh };
    case 'use-server': return state.conflictNeedsRefresh ? state : { ...state, draft: structuredClone(state.remote.settings), revision: state.remote.revision, conflict: false, error: '', testResult: null };
    case 'rebase': return state.conflictNeedsRefresh ? state : { ...state, revision: state.remote.revision, conflict: false, error: '', notice: tx('s.githubSettingsModel.38') };
    default: return state;
  }
}
