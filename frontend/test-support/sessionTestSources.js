import { readLocalizedSource as readFileSync } from './localizedSource.js';

function readSources(files) {
  return files.map((file) => readFileSync(new URL(file, import.meta.url), 'utf8')).join('\n');
}

// 源码合同覆盖明确的页面所有者，避免遍历公共依赖带入无关实现。
export function readSessionPageSource() {
  return readSources([
    '../src/pages/Sessions.jsx',
    '../src/pages/sessions/useSessionsController.js',
    '../src/pages/sessions/useSessionPageState.js',
    '../src/pages/sessions/useSessionLoaders.js',
    '../src/pages/sessions/useSessionProviderSettings.js',
    '../src/pages/sessions/useSessionRealtime.js',
    '../src/pages/sessions/useSessionProjectActions.js',
    '../src/pages/sessions/useSessionMessageActions.js',
    '../src/pages/sessions/useSessionCommands.js',
    '../src/pages/sessions/useSessionActions.js',
    '../src/pages/sessions/useSessionCreation.js',
  ]);
}

export function readSessionTranscriptSource() {
  return readSources([
    '../src/pages/sessions/SessionTranscript.jsx',
    '../src/pages/sessions/SessionTranscriptHeader.jsx',
    '../src/pages/sessions/SessionTranscriptTurns.jsx',
    '../src/pages/sessions/SessionTranscriptTools.jsx',
    '../src/pages/sessions/SessionMessageContent.jsx',
    '../src/pages/sessions/sessionTranscriptDiff.js',
  ]);
}

export function readSessionComposerSource() {
  return readSources([
    '../src/pages/sessions/SessionComposer.jsx',
    '../src/pages/sessions/SessionComposerStatus.jsx',
    '../src/pages/sessions/SessionComposerActions.jsx',
    '../src/pages/sessions/SessionRuntimeControls.jsx',
    '../src/pages/sessions/sessionComposerLabels.js',
  ]);
}
