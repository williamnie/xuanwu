// TD-8 L1/L4：按用途分模型（`pi.model_policy`）。对话模型由上方连接决定；其余用途留空即跟随对话模型。

export const POLICY_PURPOSES = [
  { id: 'triage', label: 'TRIAGE', name: '分拣', hint: '收件箱消息分拣，量大，适合便宜的小模型。' },
  { id: 'memory', label: 'MEMORY', name: '记忆整理', hint: '从对话与事件里整理长期记忆。' },
  { id: 'brief', label: 'BRIEF', name: '简报', hint: '每日 / 每周简报。' },
  { id: 'notification', label: 'NOTIFY', name: '通知改写', hint: '把系统通知改写成人话。' },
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
  if (!resolved) return '未配置';
  const source = resolved.source === 'purpose' ? '单独指定' : '跟随对话模型';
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
