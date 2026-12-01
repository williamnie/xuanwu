import { tx } from '../i18n/tx.js';
// 设置页「编程工具」行内的运行诊断：只读展示 provider runtime 状态。
export function QoderDiagnostics({ runtime }) {
  const platform = runtime?.platform_profile || {};
  const diagnostics = [
    ['CLI', runtime?.executable_ready ? platform.cli_version || tx('s.CodeAgentDiagnostics.1') : platform.cli_version || tx('s.CodeAgentDiagnostics.2')],
    ['SDK', platform.sdk_ready === false ? tx('s.CodeAgentDiagnostics.2') : platform.sdk_version || runtime?.version || tx('s.CodeAgentDiagnostics.3')],
    [tx('s.CodeAgentDiagnostics.4'), runtime?.auth_configured ? `${runtime.auth_mode || 'configured'} · ${runtime.auth_source || 'configured'}` : runtime?.auth_mode ? tx('s.CodeAgentDiagnostics.5', { auth_mode: runtime.auth_mode }) : tx('s.CodeAgentDiagnostics.6')],
    [tx('s.CodeAgentDiagnostics.7'), platform.protocol_status ? `${platform.protocol_status}${platform.protocol_version ? ` · ${platform.protocol_version}` : ''}` : tx('s.CodeAgentDiagnostics.3')],
  ];
  return (
    <dl className="code-agent-diagnostics" aria-label="Qoder runtime diagnostics">
      {diagnostics.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export function AntigravityDiagnostics({ runtime }) {
  const platform = runtime?.platform_profile || {};
  const diagnostics = [
    ['CLI', runtime?.executable_ready ? platform.cli_version || runtime?.version || tx('s.CodeAgentDiagnostics.1') : tx('s.CodeAgentDiagnostics.2')],
    [tx('s.CodeAgentDiagnostics.7'), platform.acp_version ? `ACP · ${platform.acp_version}` : 'ACP'],
    [tx('s.CodeAgentDiagnostics.4'), runtime?.executable_ready ? tx('s.CodeAgentDiagnostics.8') : tx('s.CodeAgentDiagnostics.6')],
    [tx('s.CodeAgentDiagnostics.9'), platform.app_data_dir ? `~/.gemini/${platform.app_data_dir}${platform.data_mode === 'shared' ? tx('s.CodeAgentDiagnostics.10') : tx('s.CodeAgentDiagnostics.11')}` : tx('s.CodeAgentDiagnostics.3')],
    [tx('s.CodeAgentDiagnostics.12'), antigravityPermissionLabel(platform.tool_permission)],
  ];
  return (
    <dl className="code-agent-diagnostics" aria-label="Antigravity runtime diagnostics">
      {diagnostics.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

// 非 strict 时玄武只能执行无人值守策略（受限策略会被拒绝），在卡片上直接说明。
function antigravityPermissionLabel(permission) {
  if (!permission) return tx('s.CodeAgentDiagnostics.3');
  return permission === 'strict' ? tx('s.CodeAgentDiagnostics.13') : tx('s.CodeAgentDiagnostics.14', { permission });
}
