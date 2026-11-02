import { useState } from 'react';
import { Bot, SquareTerminal, Terminal } from 'lucide-react';
import { message } from '../store/toastStore.js';
import { assertClaudeMode, claudeModeChoices, HERDR_ATTACH_COMMAND } from '../utils/claudeModes.js';

const ICONS = { sdk: Bot, herdr: SquareTerminal, 'cli-fallback': Terminal };

/**
 * Claude 运行方式选择，本机与远程节点共用；切换立即生效（进程内重建 provider），
 * 有运行中的 Claude 任务时由后端拒绝。复用 Codex 运行方式的选择器样式。
 */
export function ClaudeModeSelector({ busy, currentMode, onSaved, save, scope = '本机' }) {
  const [saving, setSaving] = useState(false);
  const select = async (mode) => {
    setSaving(true);
    try {
      const result = await save(assertClaudeMode(mode));
      onSaved?.(result);
      message.success(mode === 'herdr' ? `${scope}已切换到 herdr 原生终端` : `${scope}已切换 Claude 运行方式`);
    } catch (error) {
      message.error(error.message || '切换 Claude 运行方式失败');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="codex-backend-selector">
      <div className="codex-backend-heading">
        <strong>Claude 运行方式</strong>
        <span>切换立即生效；有运行中的 Claude 任务时需等待结束。</span>
      </div>
      <div className="codex-backend-options claude-mode-options">
        {claudeModeChoices(currentMode).map(choice => {
          const Icon = ICONS[choice.id] || Terminal;
          return (
            <button
              aria-pressed={choice.active}
              className={`codex-backend-option ${choice.active ? 'active' : ''}`}
              disabled={busy || saving || choice.active}
              key={choice.id}
              onClick={() => select(choice.id)}
              type="button"
            >
              <span className="codex-backend-option-title">
                <Icon size={15} />
                <strong>{choice.label}</strong>
                {choice.active ? <em>当前运行</em> : null}
              </span>
              <span>{choice.description}</span>
            </button>
          );
        })}
      </div>
      {currentMode === 'herdr' ? <p className="codex-backend-note">接手终端：在执行节点运行 <code>{HERDR_ATTACH_COMMAND}</code>。</p> : null}
    </div>
  );
}
