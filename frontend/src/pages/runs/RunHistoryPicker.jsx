import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import WorkRunList from '../work/WorkRunList.jsx';
import { tx } from '../../i18n/tx.js';

export default function RunHistoryPicker({ run, onSelect }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const panel = useRef(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const dismissOutside = event => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [open]);

  const close = () => {
    trigger.current?.focus();
    setOpen(false);
  };

  const handleKeyDown = event => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    const buttons = [...panel.current.querySelectorAll('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown'
      ? buttons[index + 1] || buttons[0]
      : buttons[index - 1] || buttons.at(-1);
    next?.focus();
  };

  return (
    <div className="run-history-picker" ref={root} onKeyDown={handleKeyDown}>
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-label={tx('s.runs.RunHistoryPicker.1')}
        className="run-work-link"
        onClick={() => setOpen(value => !value)}
        ref={trigger}
        type="button"
      >{tx('s.runs.RunHistoryPicker.2')} {run.sequence || '?'} {tx('s.runs.RunHistoryPicker.3')} <ChevronDown size={13} />
      </button>
      {open && (
        <div aria-label={tx('s.runs.RunHistoryPicker.4')} className="run-history-panel" id={id} ref={panel} role="group">
          <WorkRunList
            onSelectRun={runId => {
              close();
              if (runId !== run.id) onSelect(runId);
            }}
            selectedRunId={run.id}
            workId={run.work_id}
          />
        </div>
      )}
    </div>
  );
}
