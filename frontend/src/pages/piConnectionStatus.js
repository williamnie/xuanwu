import { credentialReady, sourceMatches } from './piCredentialSource.js';
import { isOAuthApi } from './piSubscriptionLogin.js';
export function piConnectionStatus({ form, oauthStatus, selectedProvider, connectionTest, subscriptionStatuses }) {
  const oauthMode = isOAuthApi(form.api);
  const test = connectionTest?.providerId === form.modelProvider && sourceMatches(form, connectionTest) ? connectionTest : null;
  const authorized = oauthMode
    ? credentialReady(form, oauthStatus, subscriptionStatuses)
    : Boolean(test?.result?.ok || (!form.apiKey.trim() && selectedProvider?.api_key_configured));
  const model = !form.modelId.trim() || (oauthMode && !authorized) ? 'untested'
    : test?.busy ? 'testing'
      : !test?.result ? 'untested'
        : test.result.ok ? 'passed' : 'failed';
  return { authorized, model };
}
