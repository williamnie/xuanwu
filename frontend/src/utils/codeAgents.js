// catalog 由调用方按项目选择：本机目录或节点目录；不合并中心工具，也不以节点在线状态覆盖可提交性。
export function availableCodeAgentIDs(catalog) {
  return new Set(
    (Array.isArray(catalog) ? catalog : [])
      .filter((entry) => entry?.enabled !== false && entry?.submittable === true && supportsIssueExecution(entry))
      .map((entry) => String(entry.id || '').trim())
      .filter(Boolean),
  );
}

export function availableAgentProfiles(profiles, catalog) {
  const available = availableCodeAgentIDs(catalog);
  return (Array.isArray(profiles) ? profiles : []).filter((profile) => available.has(String(profile?.provider || '')));
}

export function codeAgentAvailable(provider, catalog) {
  return availableCodeAgentIDs(catalog).has(String(provider || ''));
}

export function codeAgentLabel(provider, catalog) {
  const id = String(provider || '').trim();
  const entry = (Array.isArray(catalog) ? catalog : []).find(item => String(item?.id || '') === id);
  return String(entry?.label || id || 'Code Agent');
}

// 内置预设沿用执行机器上的工具配置；在节点目录里改称节点配置，避免误以为跑在中心。
export function agentProfileOptionLabel(profile, catalog) {
  const provider = String(profile?.provider || '');
  const remote = (Array.isArray(catalog) ? catalog : []).some(entry => String(entry?.id || '') === provider && entry?.node_id);
  const name = remote && String(profile?.id || '').startsWith('xuanwu-provider-')
    ? String(profile?.name || '').replace('（本机配置）', '（节点配置）')
    : profile?.name;
  return `${name} · ${profile?.model || (remote ? '节点默认模型' : '编程工具默认模型')}`;
}

export function groupedAvailableAgentProfiles(profiles, catalog) {
  const available = availableAgentProfiles(profiles, catalog);
  const groups = [];
  const byProvider = new Map();
  for (const profile of available) {
    const provider = String(profile?.provider || '').trim();
    if (!byProvider.has(provider)) {
      const group = { provider, label: codeAgentLabel(provider, catalog), profiles: [] };
      byProvider.set(provider, group);
      groups.push(group);
    }
    byProvider.get(provider).profiles.push(profile);
  }
  return groups;
}

export function unavailableSelectedAgentProfile(selectedProfileID, profiles, catalog) {
  const id = String(selectedProfileID || '').trim();
  if (!id || availableAgentProfiles(profiles, catalog).some(profile => profile.id === id)) return null;
  const profile = (Array.isArray(profiles) ? profiles : []).find(item => item?.id === id);
  return {
    id,
    name: String(profile?.name || id),
    provider: String(profile?.provider || ''),
    providerLabel: codeAgentLabel(profile?.provider, catalog),
  };
}

export function effectiveProjectProvider(project, profiles = []) {
  const defaultProfileID = String(project?.default_agent_profile_id || '');
  const profile = defaultProfileID
    ? (Array.isArray(profiles) ? profiles : []).find((item) => item?.id === defaultProfileID)
    : null;
  return String(profile?.provider || project?.provider || '');
}

function supportsIssueExecution(entry) {
  if (entry?.capabilities?.issueExecution === true) return true;
  return Array.isArray(entry?.legacy_capabilities) && entry.legacy_capabilities.includes('issue_execution');
}

// 执行速度（service tier）只有 Codex 系执行器有；Qoder / Antigravity 没有对应设置，界面上隐藏。
const PROVIDERS_WITHOUT_SERVICE_TIER = new Set(['qoder', 'antigravity']);
export function providerSupportsServiceTier(provider) {
  return !PROVIDERS_WITHOUT_SERVICE_TIER.has(String(provider || '').trim());
}

// 推理档位按模型自报的 supportedReasoningEfforts 展示，而不是固定的 Codex 档位。
const PROVIDERS_WITH_MODEL_EFFORTS = new Set(['qoder', 'antigravity']);
export function providerReportsModelEfforts(provider) {
  return PROVIDERS_WITH_MODEL_EFFORTS.has(String(provider || '').trim());
}
