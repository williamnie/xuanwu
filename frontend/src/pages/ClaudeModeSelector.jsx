import { useState } from 'react';
import { Bot, SquareTerminal, Terminal } from 'lucide-react';
import { systemApi } from '../api/system.js';
import { message } from '../store/toastStore.js';
import { claudeModeChoices, claudeModeNotice, claudeModeUpdatePayload } from '../utils/claudeModes.js';
import { RestartAction } from './SettingsChrome';

const ICONS = { sdk: Bot, herdr: SquareTerminal, 'cli-fallback': Terminal };

/** 复用 Codex 运行方式的选择器样式；保存后需重启服务才切换 provider 实现。 */
export function ClaudeModeSelector({ busy, onSaved, settings }) {
  const [saving, setSaving] = useState(false);
  if (!settings) return null;
  const notice = claudeModeNotice(settings);
  const select = async (mode) => {
    setSaving(true);
    try {
      const next = await systemApi.updateRunnerSettings(claudeModeUpdatePayload(mode));
      onSaved(next);
      if (next?.runtime_apply?.claudeMode === 'restart_required') message.warning('Claude 运行方式已保存，重启服务后生效');
      else message.success('Claude 运行方式已保存');
    } catch (error) {
      message.error(error.message || '保存 Claude 运行方式失败');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="codex-backend-selector">
      <div className="codex-backend-heading">
        <strong>Claude 运行方式</strong>
        <span>选择新任务使用 SDK 还是 herdr 原生终端；切换需要重启玄武服务。</span>
      </div>
      <div className="codex-backend-options claude-mode-options">
        {claudeModeChoices(settings).map(choice => {
          const Icon = ICONS[choice.id] || Terminal;
          return (
            <button
              aria-pressed={choice.selected}
              className={`codex-backend-option ${choice.selected ? 'active' : ''}`}
              disabled={busy || saving || choice.selected}
              key={choice.id}
              onClick={() => select(choice.id)}
              type="button"
            >
              <span className="codex-backend-option-title">
                <Icon size={15} />
                <strong>{choice.label}</strong>
                {choice.running ? <em>当前运行</em> : choice.selected ? <em>重启后生效</em> : null}
              </span>
              <span>{choice.description}</span>
            </button>
          );
        })}
      </div>
      {notice ? (
        <>
          <p className="codex-backend-note">{notice}</p>
          <RestartAction />
        </>
      ) : (
        <p className="codex-backend-note">远程节点的运行方式在节点机器上设置（XUANWU_CLAUDE_MODE），这里只影响本机。</p>
      )}
    </div>
  );
}
