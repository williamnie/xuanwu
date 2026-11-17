import { credentialReady } from './piCredentialSource.js';
import { isOAuthApi } from './piSubscriptionLogin.js';
import { Loader2, Save } from 'lucide-react';
import { connectionApiLabel } from './piProviderConnectionLabels.js';
import { Field } from './PiSettingsFields.jsx';

export function SupervisorBehaviorSettings({ state }) {
  return (
    <>
      <AppliedModelSummary state={state} />
      <details className="settings-more-disclosure supervisor-more-options">
        <summary><span><strong>更多选项</strong><small>给玄武的长期说明</small></span></summary>
        <Field label="给玄武的长期说明">
          <textarea className="form-control" rows={4} value={state.form.instructions} onChange={(event) => state.updateField('instructions', event.target.value)} />
        </Field>
      </details>
      <SupervisorEnableField form={state.form} updateField={state.updateField} />
      <SaveRow onSave={state.handleAgentSave} saving={state.saving} disabled={isOAuthApi(state.form.api) && !credentialReady(state.form, state.oauthStatus, state.subscriptionStatuses)} />
    </>
  );
}

function AppliedModelSummary({ state }) {
  return (
    <div className="supervisor-applied-model">
      <span><small>当前默认模型</small><strong>{connectionApiLabel(state.form.api)} · {state.form.modelId}</strong></span>
      <em>在上方连接区修改</em>
    </div>
  );
}

function SupervisorEnableField({ form, updateField }) {
  return <label className="supervisor-enable-field"><input type="checkbox" checked={form.enabled} onChange={(event) => updateField('enabled', event.target.checked)} /> 启用玄武助手</label>;
}

function SaveRow({ onSave, saving, disabled }) {
  return (
    <div className="supervisor-save-row">
      <button className="btn btn-secondary" onClick={onSave} disabled={saving || disabled} type="button">{saving ? <Loader2 size={14} className="spin-animation" /> : <Save size={14} />} 保存运行偏好</button>
      <span>保存启用状态与长期说明，不会改写上方连接凭据；名字、性格和口吻在下方 Soul 中填写。</span>
    </div>
  );
}
