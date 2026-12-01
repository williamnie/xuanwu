import { useState } from 'react';
import { Bot, SquareTerminal, Terminal } from 'lucide-react';
import { message } from '../store/toastStore.js';
import { assertClaudeMode, claudeModeChoices } from '../utils/claudeModes.js';
import { tx } from '../i18n/tx.js';

const ICONS = { sdk: Bot, herdr: SquareTerminal, 'cli-fallback': Terminal };

/**
 * Claude 运行方式选择，本机与远程节点共用；切换立即生效（进程内重建 provider），
 * 有运行中的 Claude 任务时由后端拒绝。复用 Codex 运行方式的选择器样式。
 */
export function ClaudeModeSelector({ busy, currentMode, onSaved, save, scope = tx('s.ClaudeModeSelector.1') }) {
  const [saving, setSaving] = useState(false);
  const select = async (mode) => {
    setSaving(true);
    try {
      const result = await save(assertClaudeMode(mode));
      onSaved?.(result);
      message.success(mode === 'herdr' ? tx('s.ClaudeModeSelector.2', { scope }) : tx('s.ClaudeModeSelector.3', { scope }));
    } catch (error) {
      message.error(error.message || tx('s.ClaudeModeSelector.4'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="codex-backend-selector">
      <div className="codex-backend-heading">
        <strong>{tx('s.ClaudeModeSelector.5')}</strong>
        <span>{tx('s.ClaudeModeSelector.6')}</span>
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
                {choice.active ? <em>{tx('s.ClaudeModeSelector.7')}</em> : null}
              </span>
              <span>{choice.description}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
