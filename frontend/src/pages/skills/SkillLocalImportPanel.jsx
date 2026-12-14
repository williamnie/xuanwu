import { useCallback, useEffect, useRef, useState } from 'react';
import { skillLibraryApi } from '../../api/skillLibrary.js';
import {
  candidateBlocker,
  candidateKey,
  importRequest,
  importResultText,
} from './skillSectionsModel.js';
import { tx } from '../../i18n/tx.js';
import { SkillLocalImportView } from './SkillLocalImportView.jsx';

export { SkillLocalImportView };

/**
 * TD-5 第 7 节 / TD-8 B3：从本机 Claude Code、Codex、Agents、Pi 及项目目录发现并导入技能。
 * 自动按技能 ID 去重并按用途分类，支持按组/全选勾选后一键批量导入。
 */
export default function SkillLocalImportPanel({ projectId = '', onImported, installed, discovered = [], query = '' }) {
  const [state, setState] = useState({ loading: true, error: '', candidates: [], sources: [], duplicate_count: 0 });
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState(null);
  const [selected, setSelected] = useState([]);
  const [activeCategory, setActiveCategory] = useState('all');
  const [result, setResult] = useState(null);
  const sequence = useRef(0);

  const scan = useCallback(async () => {
    const current = ++sequence.current;
    setState(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const response = await skillLibraryApi.localImportCandidates(projectId);
      if (current === sequence.current) {
        setState({
          loading: false,
          error: '',
          candidates: response?.candidates || [],
          sources: response?.sources || [],
          duplicate_count: response?.duplicate_count || 0,
          server_local: response?.server_local,
        });
      }
    } catch (failure) {
      if (current === sequence.current) {
        setState(previous => ({ ...previous, loading: false, error: failure.message || tx('s.skills.SkillLocalImportPanel.1'), candidates: [] }));
      }
    }
  }, [projectId]);

  const invalidate = useCallback(() => { sequence.current++; }, []);
  useEffect(() => { void scan(); return invalidate; }, [scan, invalidate]);

  const importCandidates = async candidates => {
    const targets = candidates.filter(candidate => !candidateBlocker(candidate));
    if (busy || !targets.length) return;
    const results = [];
    let lastSucceeded = null;
    setResult(null);
    setProgress(targets.length > 1 ? { done: 0, total: targets.length } : null);
    for (let index = 0; index < targets.length; index++) {
      const candidate = targets[index];
      setBusy(candidateKey(candidate));
      if (targets.length > 1) setProgress({ done: index + 1, total: targets.length });
      try {
        const response = await skillLibraryApi.localImport(importRequest(candidate));
        lastSucceeded = response;
        results.push({ ok: true, text: importResultText(response), notices: response?.notices || [], dropped: response?.dropped || [] });
        setSelected(previous => previous.filter(key => key !== candidateKey(candidate)));
      } catch (failure) {
        results.push({
          ok: false,
          text: tx('s.skills.SkillLocalImportPanel.3', { value: candidate.id || candidate.name, value2: failure.message || tx('s.skills.SkillLocalImportPanel.2') }),
          notices: [],
          dropped: [],
        });
      }
    }
    setResult({
      ok: results.every(item => item.ok),
      text: results.map(item => item.text).join(tx('s.skills.SkillLocalImportPanel.4')),
      notices: results.flatMap(item => item.notices),
      dropped: results.flatMap(item => item.dropped),
    });
    if (lastSucceeded) {
      await Promise.all([onImported?.(lastSucceeded), scan()]);
    }
    setProgress(null);
    setBusy('');
  };

  const candidates = state.candidates.filter(candidate => !installed || candidate.status !== 'imported');
  const hasSkill = (list, skill) => list.some(item => item.id === skill.id || item.id === skill.name || item.id === skill.id?.split(':').at(-1));
  const missing = discovered.filter(skill =>
    !skill.source_path?.startsWith('repo:')
    && !skill.source_path?.startsWith('runner-package:')
    && !skill.source_path?.startsWith('runtime:')
    && !(installed && hasSkill(installed, skill))
    && !hasSkill(state.candidates, skill)
  );
  const needle = query.trim().toLowerCase();
  const visible = [...candidates, ...missing.map(skill => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    source: skill.source_path,
    agent: skill.source_path?.startsWith('codex-') ? 'codex' : 'pi',
    problems: [tx('s.skills.SkillLocalImportPanel.5')],
    importable: false,
  }))].filter(candidate => !needle || `${candidate.id} ${candidate.source} ${candidate.summary || ''} ${candidate.description || ''}`.toLowerCase().includes(needle));

  const selectedCandidates = visible.filter(candidate => selected.includes(candidateKey(candidate)) && !candidateBlocker(candidate));
  const toggle = candidate => setSelected(previous => previous.includes(candidateKey(candidate))
    ? previous.filter(key => key !== candidateKey(candidate))
    : [...previous, candidateKey(candidate)]);
  const toggleMany = (items, selectAll) => {
    const keys = items.filter(item => !candidateBlocker(item)).map(candidateKey);
    if (!keys.length) return;
    setSelected(previous => selectAll
      ? [...new Set([...previous, ...keys])]
      : previous.filter(key => !keys.includes(key)));
  };
  const clearSelected = () => setSelected([]);

  return (
    <SkillLocalImportView
      activeCategory={activeCategory}
      busy={busy}
      onCategoryChange={setActiveCategory}
      onClearSelected={clearSelected}
      onImport={candidate => importCandidates([candidate])}
      onInstallSelected={() => importCandidates(selectedCandidates)}
      onRescan={scan}
      onToggle={toggle}
      onToggleMany={toggleMany}
      progress={progress}
      result={result}
      selected={selected}
      selectedCount={selectedCandidates.length}
      state={{ ...state, candidates: visible }}
    />
  );
}
