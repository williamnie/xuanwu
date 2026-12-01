import { useLayoutEffect, useRef } from 'react';
import { scrollPromptSuggestionIntoView } from './promptEditorSuggestions';
import { tx } from '../../i18n/tx.js';

export default function PromptSuggestionMenu({ items, activeIndex, onPick }) {
  const activeItemRef = useRef(null);

  useLayoutEffect(() => {
    scrollPromptSuggestionIntoView(activeItemRef.current);
  }, [activeIndex, items]);

  return (
    <div className="prompt-suggestion-menu" role="listbox" aria-label={tx('s.components.editor.PromptSuggestionMenu.1')}>
      {items.map((item, index) => (
        <button
          key={item.id || `${item.trigger}-${item.label}`}
          ref={index === activeIndex ? activeItemRef : null}
          type="button"
          className={`prompt-suggestion-item ${index === activeIndex ? 'active' : ''}`}
          role="option"
          aria-selected={index === activeIndex}
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(item);
          }}
        >
          <span className="prompt-suggestion-label">{item.label}</span>
          {item.description && <span className="prompt-suggestion-description">{item.description}</span>}
        </button>
      ))}
      <div className="prompt-suggestion-hint">{tx('s.components.editor.PromptSuggestionMenu.2')}</div>
    </div>
  );
}
