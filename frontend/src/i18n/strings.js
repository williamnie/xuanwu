// 由各页面抽出的界面文案（键名 s.<文件路径>.<序号>），按区域分片，每片不超过 300 行。
import ZH_Api from './zh-CN/strings/api.js';
import ZH_Assistant from './zh-CN/strings/assistant.js';
import ZH_AssistantModules from './zh-CN/strings/assistantModules.js';
import ZH_Autonomy from './zh-CN/strings/autonomy.js';
import ZH_Brand from './zh-CN/strings/brand.js';
import ZH_Circle from './zh-CN/strings/circle.js';
import ZH_CodexImportPreview from './zh-CN/strings/codexImportPreview.js';
import ZH_CommandCenter from './zh-CN/strings/command-center.js';
import ZH_CommandCenter2 from './zh-CN/strings/command-center-2.js';
import ZH_Components from './zh-CN/strings/components.js';
import ZH_Contact from './zh-CN/strings/contact.js';
import ZH_ExternalSessions from './zh-CN/strings/external-sessions.js';
import ZH_GithubSaveApply from './zh-CN/strings/githubSaveApply.js';
import ZH_GithubSettingsModel from './zh-CN/strings/githubSettingsModel.js';
import ZH_JevSkillSettingsModel from './zh-CN/strings/jevSkillSettingsModel.js';
import ZH_Memory from './zh-CN/strings/memory.js';
import ZH_Messages from './zh-CN/strings/messages.js';
import ZH_NativeTerminalModel from './zh-CN/strings/nativeTerminalModel.js';
import ZH_Onboarding from './zh-CN/strings/onboarding.js';
import ZH_Pages from './zh-CN/strings/pages.js';
import ZH_Pages2 from './zh-CN/strings/pages-2.js';
import ZH_Pages3 from './zh-CN/strings/pages-3.js';
import ZH_Pages4 from './zh-CN/strings/pages-4.js';
import ZH_PiAgentConnectionActions from './zh-CN/strings/piAgentConnectionActions.js';
import ZH_PiAgentOAuthActions from './zh-CN/strings/piAgentOAuthActions.js';
import ZH_PiAgentSettingsForm from './zh-CN/strings/piAgentSettingsForm.js';
import ZH_PiAgentSettingsPersistence from './zh-CN/strings/piAgentSettingsPersistence.js';
import ZH_PiAgentSettingsState from './zh-CN/strings/piAgentSettingsState.js';
import ZH_PiChatComposer from './zh-CN/strings/piChatComposer.js';
import ZH_PiChatDiagnostics from './zh-CN/strings/piChatDiagnostics.js';
import ZH_PiChatFields from './zh-CN/strings/piChatFields.js';
import ZH_PiChatMessageActions from './zh-CN/strings/piChatMessageActions.js';
import ZH_PiChatMessageContent from './zh-CN/strings/piChatMessageContent.js';
import ZH_PiChatPendingActions from './zh-CN/strings/piChatPendingActions.js';
import ZH_PiChatPresentation from './zh-CN/strings/piChatPresentation.js';
import ZH_PiChatProjectContext from './zh-CN/strings/piChatProjectContext.js';
import ZH_PiMcpServerAccessActions from './zh-CN/strings/piMcpServerAccessActions.js';
import ZH_PiModelPolicy from './zh-CN/strings/piModelPolicy.js';
import ZH_PiProviderConnectionLabels from './zh-CN/strings/piProviderConnectionLabels.js';
import ZH_PiSubscriptionLogin from './zh-CN/strings/piSubscriptionLogin.js';
import ZH_ProjectHold from './zh-CN/strings/projectHold.js';
import ZH_ProjectModelOptions from './zh-CN/strings/projectModelOptions.js';
import ZH_ProjectPresetCatalog from './zh-CN/strings/projectPresetCatalog.js';
import ZH_Projects from './zh-CN/strings/projects.js';
import ZH_RemoteNodesModel from './zh-CN/strings/remoteNodesModel.js';
import ZH_Runs from './zh-CN/strings/runs.js';
import ZH_Sessions from './zh-CN/strings/sessions.js';
import ZH_SettingsNavigation from './zh-CN/strings/settingsNavigation.js';
import ZH_SettingsProductModels from './zh-CN/strings/settingsProductModels.js';
import ZH_Skills from './zh-CN/strings/skills.js';
import ZH_Soul from './zh-CN/strings/soul.js';
import ZH_SourcePlugins from './zh-CN/strings/source-plugins.js';
import ZH_TriageDebug from './zh-CN/strings/triage-debug.js';
import ZH_UseAppNavigation from './zh-CN/strings/useAppNavigation.js';
import ZH_Utils from './zh-CN/strings/utils.js';
import ZH_Version from './zh-CN/strings/version.js';
import ZH_Work from './zh-CN/strings/work.js';
import ZH_WorkDetailModel from './zh-CN/strings/workDetailModel.js';
import EN_Api from './en-US/strings/api.js';
import EN_Assistant from './en-US/strings/assistant.js';
import EN_AssistantModules from './en-US/strings/assistantModules.js';
import EN_Autonomy from './en-US/strings/autonomy.js';
import EN_Brand from './en-US/strings/brand.js';
import EN_Circle from './en-US/strings/circle.js';
import EN_CodexImportPreview from './en-US/strings/codexImportPreview.js';
import EN_CommandCenter from './en-US/strings/command-center.js';
import EN_CommandCenter2 from './en-US/strings/command-center-2.js';
import EN_Components from './en-US/strings/components.js';
import EN_Contact from './en-US/strings/contact.js';
import EN_ExternalSessions from './en-US/strings/external-sessions.js';
import EN_GithubSaveApply from './en-US/strings/githubSaveApply.js';
import EN_GithubSettingsModel from './en-US/strings/githubSettingsModel.js';
import EN_JevSkillSettingsModel from './en-US/strings/jevSkillSettingsModel.js';
import EN_Memory from './en-US/strings/memory.js';
import EN_Messages from './en-US/strings/messages.js';
import EN_NativeTerminalModel from './en-US/strings/nativeTerminalModel.js';
import EN_Onboarding from './en-US/strings/onboarding.js';
import EN_Pages from './en-US/strings/pages.js';
import EN_Pages2 from './en-US/strings/pages-2.js';
import EN_Pages3 from './en-US/strings/pages-3.js';
import EN_Pages4 from './en-US/strings/pages-4.js';
import EN_PiAgentConnectionActions from './en-US/strings/piAgentConnectionActions.js';
import EN_PiAgentOAuthActions from './en-US/strings/piAgentOAuthActions.js';
import EN_PiAgentSettingsForm from './en-US/strings/piAgentSettingsForm.js';
import EN_PiAgentSettingsPersistence from './en-US/strings/piAgentSettingsPersistence.js';
import EN_PiAgentSettingsState from './en-US/strings/piAgentSettingsState.js';
import EN_PiChatComposer from './en-US/strings/piChatComposer.js';
import EN_PiChatDiagnostics from './en-US/strings/piChatDiagnostics.js';
import EN_PiChatFields from './en-US/strings/piChatFields.js';
import EN_PiChatMessageActions from './en-US/strings/piChatMessageActions.js';
import EN_PiChatMessageContent from './en-US/strings/piChatMessageContent.js';
import EN_PiChatPendingActions from './en-US/strings/piChatPendingActions.js';
import EN_PiChatPresentation from './en-US/strings/piChatPresentation.js';
import EN_PiChatProjectContext from './en-US/strings/piChatProjectContext.js';
import EN_PiMcpServerAccessActions from './en-US/strings/piMcpServerAccessActions.js';
import EN_PiModelPolicy from './en-US/strings/piModelPolicy.js';
import EN_PiProviderConnectionLabels from './en-US/strings/piProviderConnectionLabels.js';
import EN_PiSubscriptionLogin from './en-US/strings/piSubscriptionLogin.js';
import EN_ProjectHold from './en-US/strings/projectHold.js';
import EN_ProjectModelOptions from './en-US/strings/projectModelOptions.js';
import EN_ProjectPresetCatalog from './en-US/strings/projectPresetCatalog.js';
import EN_Projects from './en-US/strings/projects.js';
import EN_RemoteNodesModel from './en-US/strings/remoteNodesModel.js';
import EN_Runs from './en-US/strings/runs.js';
import EN_Sessions from './en-US/strings/sessions.js';
import EN_SettingsNavigation from './en-US/strings/settingsNavigation.js';
import EN_SettingsProductModels from './en-US/strings/settingsProductModels.js';
import EN_Skills from './en-US/strings/skills.js';
import EN_Soul from './en-US/strings/soul.js';
import EN_SourcePlugins from './en-US/strings/source-plugins.js';
import EN_TriageDebug from './en-US/strings/triage-debug.js';
import EN_UseAppNavigation from './en-US/strings/useAppNavigation.js';
import EN_Utils from './en-US/strings/utils.js';
import EN_Version from './en-US/strings/version.js';
import EN_Work from './en-US/strings/work.js';
import EN_WorkDetailModel from './en-US/strings/workDetailModel.js';

export const ZH_STRINGS = Object.freeze({
  ...ZH_Api,
  ...ZH_Assistant,
  ...ZH_AssistantModules,
  ...ZH_Autonomy,
  ...ZH_Brand,
  ...ZH_Circle,
  ...ZH_CodexImportPreview,
  ...ZH_CommandCenter,
  ...ZH_CommandCenter2,
  ...ZH_Components,
  ...ZH_Contact,
  ...ZH_ExternalSessions,
  ...ZH_GithubSaveApply,
  ...ZH_GithubSettingsModel,
  ...ZH_JevSkillSettingsModel,
  ...ZH_Memory,
  ...ZH_Messages,
  ...ZH_NativeTerminalModel,
  ...ZH_Onboarding,
  ...ZH_Pages,
  ...ZH_Pages2,
  ...ZH_Pages3,
  ...ZH_Pages4,
  ...ZH_PiAgentConnectionActions,
  ...ZH_PiAgentOAuthActions,
  ...ZH_PiAgentSettingsForm,
  ...ZH_PiAgentSettingsPersistence,
  ...ZH_PiAgentSettingsState,
  ...ZH_PiChatComposer,
  ...ZH_PiChatDiagnostics,
  ...ZH_PiChatFields,
  ...ZH_PiChatMessageActions,
  ...ZH_PiChatMessageContent,
  ...ZH_PiChatPendingActions,
  ...ZH_PiChatPresentation,
  ...ZH_PiChatProjectContext,
  ...ZH_PiMcpServerAccessActions,
  ...ZH_PiModelPolicy,
  ...ZH_PiProviderConnectionLabels,
  ...ZH_PiSubscriptionLogin,
  ...ZH_ProjectHold,
  ...ZH_ProjectModelOptions,
  ...ZH_ProjectPresetCatalog,
  ...ZH_Projects,
  ...ZH_RemoteNodesModel,
  ...ZH_Runs,
  ...ZH_Sessions,
  ...ZH_SettingsNavigation,
  ...ZH_SettingsProductModels,
  ...ZH_Skills,
  ...ZH_Soul,
  ...ZH_SourcePlugins,
  ...ZH_TriageDebug,
  ...ZH_UseAppNavigation,
  ...ZH_Utils,
  ...ZH_Version,
  ...ZH_Work,
  ...ZH_WorkDetailModel,
});
export const EN_STRINGS = Object.freeze({
  ...EN_Api,
  ...EN_Assistant,
  ...EN_AssistantModules,
  ...EN_Autonomy,
  ...EN_Brand,
  ...EN_Circle,
  ...EN_CodexImportPreview,
  ...EN_CommandCenter,
  ...EN_CommandCenter2,
  ...EN_Components,
  ...EN_Contact,
  ...EN_ExternalSessions,
  ...EN_GithubSaveApply,
  ...EN_GithubSettingsModel,
  ...EN_JevSkillSettingsModel,
  ...EN_Memory,
  ...EN_Messages,
  ...EN_NativeTerminalModel,
  ...EN_Onboarding,
  ...EN_Pages,
  ...EN_Pages2,
  ...EN_Pages3,
  ...EN_Pages4,
  ...EN_PiAgentConnectionActions,
  ...EN_PiAgentOAuthActions,
  ...EN_PiAgentSettingsForm,
  ...EN_PiAgentSettingsPersistence,
  ...EN_PiAgentSettingsState,
  ...EN_PiChatComposer,
  ...EN_PiChatDiagnostics,
  ...EN_PiChatFields,
  ...EN_PiChatMessageActions,
  ...EN_PiChatMessageContent,
  ...EN_PiChatPendingActions,
  ...EN_PiChatPresentation,
  ...EN_PiChatProjectContext,
  ...EN_PiMcpServerAccessActions,
  ...EN_PiModelPolicy,
  ...EN_PiProviderConnectionLabels,
  ...EN_PiSubscriptionLogin,
  ...EN_ProjectHold,
  ...EN_ProjectModelOptions,
  ...EN_ProjectPresetCatalog,
  ...EN_Projects,
  ...EN_RemoteNodesModel,
  ...EN_Runs,
  ...EN_Sessions,
  ...EN_SettingsNavigation,
  ...EN_SettingsProductModels,
  ...EN_Skills,
  ...EN_Soul,
  ...EN_SourcePlugins,
  ...EN_TriageDebug,
  ...EN_UseAppNavigation,
  ...EN_Utils,
  ...EN_Version,
  ...EN_Work,
  ...EN_WorkDetailModel,
});
