import { readAppSource } from '../../test-support/readAppSource.js';

import assert from 'node:assert/strict';
import { readLocalizedSource as readFileSync } from '../../test-support/localizedSource.js';
import test from 'node:test';

const css = readFileSync(new URL('./GlobalAskComposer.css', import.meta.url), 'utf8');
const source = readFileSync(new URL('./GlobalAskComposer.jsx', import.meta.url), 'utf8');

test('global composer uses the verified editor keyboard and upload surface', () => {
  assert.match(source, /<SessionComposer/);
  assert.match(source, /onSubmit=\{handleSubmit\}/);
  assert.match(source, /suggestions=\{suggestions\}/);
  assert.match(source, /referenceDetails=\{referenceDetails\}/);
  assert.match(source, /requirePrompt/);
  assert.doesNotMatch(source, /window\.alert|window\.confirm/);
});

test('global Work suggestions use one bounded page instead of a full ledger fan-out', () => {
  assert.match(source, /workApi\.getWorks\(\)/);
  assert.doesNotMatch(source, /workApi\.getAllWorks\(\)/);
});

test('the launcher starts collapsed and both sizes occupy space beside the scrolling content', () => {
  assert.match(source, /const \[expanded, setExpanded\] = useState\(false\)/);
  assert.match(css, /\.app-container:has\(> \.global-ask-composer-shell\) \{[^}]*flex-direction: column/);
  assert.match(css, /> \.main-content \{[^}]*min-height: 0/);
  assert.doesNotMatch(css, /position:\s*(fixed|absolute)/);
  assert.match(css, /padding-bottom: max\(var\(--space-2\), env\(safe-area-inset-bottom\)\)/);
});

test('page and portal dialog composers hide the global overlay without matching its own editor', () => {
  assert.match(css, /\.main-content:has\(\.prompt-editor-shell\.composer\) ~ \.global-ask-composer-shell,\s*body:has\(> \.modal-overlay \.prompt-editor-shell\.composer\) \.global-ask-composer-shell\s*\{\s*display:\s*none;/);
  assert.doesNotMatch(css, /(?:body|\.app-container):has\(\.prompt-editor-shell\.composer\)/);
  const app = readAppSource();
  assert.match(app, /<main className="main-content"[\s\S]*?<\/main>[\s\S]*?<GlobalAskComposer/);
  const editor = readFileSync(new URL('./editor/PromptEditor.jsx', import.meta.url), 'utf8');
  assert.match(editor, /prompt-editor-shell \$\{isComposer \? 'composer' : ''\}/);
});
