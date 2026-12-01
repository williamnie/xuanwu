import { tx } from '../i18n/tx.js';
// TD-8 L1/L4：按用途分模型（`pi.model_policy`）。对话模型由上方连接决定；其余用途留空即跟随对话模型。

export const POLICY_PURPOSES = [
  { id: 'triage', label: 'TRIAGE', name: tx('s.piModelPolicy.1'), hint: tx('s.piModelPolicy.2') },
  { id: 'memory', label: 'MEMORY', name: tx('s.piModelPolicy.3'), hint: tx('s.piModelPolicy.4') },
  { id: 'brief', label: 'BRIEF', name: tx('s.piModelPolicy.5'), hint: tx('s.piModelPolicy.6') },
  { id: 'notification', label: 'NOTIFY', name: tx('s.piModelPolicy.7'), hint: tx('s.piModelPolicy.8') },
];

/** 从服务端读到的已保存策略得到编辑草稿：每个用途 `{ custom, provider, model }`。 */
export function draftFromPolicy(stored) {
  return Object.fromEntries(POLICY_PURPOSES.map(({ id }) => {
    const choice = stored?.[id];
    return [id, { custom: Boolean(choice), provider: choice?.provider || '', model: choice?.model || '' }];
  }));
}

export function draftValid(draft) {
  return POLICY_PURPOSES.every(({ id }) => !draft[id]?.custom || (draft[id].provider.trim() && draft[id].model.trim()));
}

export function draftChanged(draft, stored) {
  const base = draftFromPolicy(stored);
  return POLICY_PURPOSES.some(({ id }) => {
    const a = draft[id];
    const b = base[id];
    if (a.custom !== b.custom) return true;
    return a.custom && (a.provider.trim() !== b.provider || a.model.trim() !== b.model);
  });
}

/** PUT 的请求体：chat 取当前生效的对话模型；没单独指定的用途为 null（回落到对话模型）。 */
export function policyPayload(chat, draft) {
  return {
    chat,
    ...Object.fromEntries(POLICY_PURPOSES.map(({ id }) => [id, draft[id]?.custom
      ? { provider: draft[id].provider.trim(), model: draft[id].model.trim() }
      : null])),
  };
}

export function resolvedLabel(resolved) {
  if (!resolved) return tx('s.piModelPolicy.9');
  const source = resolved.source === 'purpose' ? tx('s.piModelPolicy.10') : tx('s.piModelPolicy.11');
  return `${resolved.provider} / ${resolved.model} · ${source}`;
}

/** 填写 provider 时的候选：已保存的连接、已订阅登录的服务商、对话模型的服务商。 */
export function providerSuggestions(providers = [], oauthProviders = [], chat = null) {
  return [...new Set([
    chat?.provider,
    ...providers.map((item) => item.id),
    ...oauthProviders.filter((item) => item.configured).map((item) => item.id),
  ].filter(Boolean))];
}
