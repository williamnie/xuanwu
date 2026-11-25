// 设置页「编程工具」行内的运行诊断：只读展示 provider runtime 状态。
export function QoderDiagnostics({ runtime }) {
  const platform = runtime?.platform_profile || {};
  const diagnostics = [
    ['CLI', runtime?.executable_ready ? platform.cli_version || '已就绪' : platform.cli_version || '不可用'],
    ['SDK', platform.sdk_ready === false ? '不可用' : platform.sdk_version || runtime?.version || '未知'],
    ['认证', runtime?.auth_configured ? `${runtime.auth_mode || 'configured'} · ${runtime.auth_source || 'configured'}` : runtime?.auth_mode ? `${runtime.auth_mode} · 未配置` : '未配置'],
    ['协议', platform.protocol_status ? `${platform.protocol_status}${platform.protocol_version ? ` · ${platform.protocol_version}` : ''}` : '未知'],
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
    ['CLI', runtime?.executable_ready ? platform.cli_version || runtime?.version || '已就绪' : '不可用'],
    ['协议', platform.acp_version ? `ACP · ${platform.acp_version}` : 'ACP'],
    ['认证', runtime?.executable_ready ? 'agy 本机登录' : '未配置'],
    ['数据目录', platform.app_data_dir ? `~/.gemini/${platform.app_data_dir}${platform.data_mode === 'shared' ? '（与本机 agy 共用）' : '（玄武独占）'}` : '未知'],
    ['权限', antigravityPermissionLabel(platform.tool_permission)],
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
  if (!permission) return '未知';
  return permission === 'strict' ? 'strict · 全部策略可用' : `${permission} · 仅无人值守`;
}
