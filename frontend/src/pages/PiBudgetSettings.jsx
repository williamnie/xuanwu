import { Loader2, Save } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { assistantApi } from '../api/assistant.js';
import { message } from '../store/toastStore';
import { tx } from '../i18n/tx.js';

const PRICE_FIELDS = ['input', 'cached', 'output'];

/**
 * 每日模型预算（后端 pi/runtime/modelBudget.ts）：玄武所有模型调用当天估算花费到线就全部停下并通知主人，
 * 第二天 0 点恢复；调高上限立即恢复。单价按「美元 / 百万 token」，没填的模型按偏贵的兜底价估算。
 */
export function BudgetSettings({ state }) {
  const [view, setView] = useState(null);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const modelKey = `${state.form.modelProvider}/${state.form.modelId}`;

  const load = useCallback(async () => {
    try {
      const next = await assistantApi.getPiBudget();
      setView(next);
      setDraft(draftFrom(next, modelKey));
    } catch (err) {
      message.error(err.message || tx('s.PiBudgetSettings.loadFailed'));
    }
  }, [modelKey]);

  useEffect(() => { void load(); }, [load]);

  if (!view || !draft) return <p className="model-policy-empty"><Loader2 size={13} className="spin-animation" /> {tx('s.PiBudgetSettings.loading')}</p>;
  const daily = Number(draft.daily);
  const prices = PRICE_FIELDS.map((field) => draft[field]);
  const noPrice = prices.every((value) => value === '');
  const fullPrice = prices.every((value) => value !== '' && Number(value) >= 0);
  const valid = daily > 0 && (noPrice || fullPrice);
  const save = async () => {
    setSaving(true);
    try {
      const otherPrices = Object.fromEntries(Object.entries(view.prices || {}).filter(([key]) => key !== modelKey));
      const nextPrices = noPrice ? otherPrices : { ...otherPrices, [modelKey]: Object.fromEntries(PRICE_FIELDS.map((field) => [field, Number(draft[field])])) };
      const next = await assistantApi.updatePiBudget({ daily_usd: daily, prices: nextPrices });
      setView(next);
      setDraft(draftFrom(next, modelKey));
      message.success(tx('s.PiBudgetSettings.saved'));
    } catch (err) {
      message.error(err.message || tx('s.PiBudgetSettings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };
  const update = (field) => (event) => setDraft((current) => ({ ...current, [field]: event.target.value }));

  return (
    <div className="model-policy-settings">
      <div className="model-policy-row model-policy-chat">
        <span className="ds-mono-label">{tx('s.PiBudgetSettings.today')}</span>
        <div>
          <strong>{tx('s.PiBudgetSettings.spent', { spent: money(view.spent_usd), daily: money(view.daily_usd) })}</strong>
          <small>{view.blocked ? tx('s.PiBudgetSettings.blocked') : tx('s.PiBudgetSettings.open')}</small>
        </div>
      </div>
      <div className="model-policy-row">
        <span className="ds-mono-label">{tx('s.PiBudgetSettings.limit')}</span>
        <div><strong>{tx('s.PiBudgetSettings.limitName')}</strong><small>{tx('s.PiBudgetSettings.limitHint')}</small></div>
        <div className="model-policy-controls">
          <input aria-label={tx('s.PiBudgetSettings.limitName')} className="form-control" inputMode="decimal" min="0" onChange={update('daily')} step="0.5" type="number" value={draft.daily} />
        </div>
      </div>
      <div className="model-policy-row">
        <span className="ds-mono-label">{tx('s.PiBudgetSettings.price')}</span>
        <div>
          <strong>{modelKey}</strong>
          <small>{tx('s.PiBudgetSettings.priceHint', view.fallback_price)}</small>
        </div>
        <div className="model-policy-controls">
          {PRICE_FIELDS.map((field) => (
            <input aria-label={tx(`s.PiBudgetSettings.${field}`)} className="form-control" key={field} min="0" onChange={update(field)} placeholder={tx(`s.PiBudgetSettings.${field}`)} step="any" type="number" value={draft[field]} />
          ))}
        </div>
      </div>
      <footer className="model-policy-actions">
        <span>{tx('s.PiBudgetSettings.footer')}</span>
        <button className="btn btn-secondary" disabled={!valid || saving} onClick={save} type="button">
          {saving ? <Loader2 size={14} className="spin-animation" /> : <Save size={14} />} {tx('s.PiBudgetSettings.save')}</button>
      </footer>
    </div>
  );
}

function draftFrom(view, modelKey) {
  const price = view?.prices?.[modelKey];
  return {
    daily: String(view?.daily_usd ?? ''),
    ...Object.fromEntries(PRICE_FIELDS.map((field) => [field, price ? String(price[field]) : ''])),
  };
}

function money(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}
