import { matterSessionsMigration } from "./158_matter_sessions.ts";
import { matterWaitingPersonMigration } from "./154_matter_waiting_person.ts";
import { appDeviceClientMigration } from "./155_app_device_client.ts";
import { piModelUsageMigration } from "./156_pi_model_usage.ts";
import { continuationApprovalsMigration } from "./157_continuation_approvals.ts";
import { memoryReflectionRolloutCursorMigration } from "./153_memory_reflection_rollout_cursor.ts";
import { memoryReviewSourcesMigration } from "./152_memory_review_sources.ts";
import { piMemoryCandidatesMigration } from "./134_pi_memory_candidates.ts";
import { scheduleKindsMigration } from "./135_schedule_kinds.ts";
import { piSkillBusinessMigration } from "./136_pi_skill_business.ts";
import { ownSessionSummariesMigration } from "./137_own_session_summaries.ts";
import { builtinAntigravityExecutorProfileMigration } from "./138_builtin_antigravity_executor_profile.ts";
import { appMessageCardRefsMigration } from "./139_app_message_card_refs.ts";
import { appMessageAttachmentsMigration } from "./140_app_message_attachments.ts";
import { mcpInstanceGrantsMigration } from "./141_mcp_instance_grants.ts";
import { mcpOAuthMigration } from "./142_mcp_oauth.ts";
import { appMessageToolsMigration } from "./143_app_message_tools.ts";
import { proposalResolutionMigration } from "./144_proposal_resolution.ts";
import { handlingCasesMigration } from "./145_handling_cases.ts";
import { ownSessionRemainingMigration } from "./148_own_session_remaining.ts";
import { mattersMigration } from "./149_matters.ts";
import { memorySubtractionAndFtsMigration } from "./150_memory_subtraction_and_fts.ts";
import { behaviorFeedbackMigration } from "./151_behavior_feedback.ts";
import { projectNotesMigration } from "./147_project_notes.ts";
import { standingInstructionsMigration } from "./146_standing_instructions.ts";
import { piMemoryDigestMigration } from "./133_pi_memory_digest.ts";
import { piMemoryRecentSocialMigration } from "./132_pi_memory_recent_social.ts";
import { agentTurnProgressMigration } from "./131_agent_turn_progress.ts";
import { desktopTurnSequenceMigration } from "./130_desktop_turn_sequence.ts";
import { agentTurnsMigration } from "./129_agent_turns.ts";
import { piMemoryImportMachineMigration } from "./128_pi_memory_import_machine.ts";
import { proactiveUnlimitedMigration } from "./127_proactive_unlimited.ts";
import { inboxAutonomyUnlimitedMigration } from "./126_inbox_autonomy_unlimited.ts";
import { contactUnlimitedMigration } from "./125_contact_unlimited.ts";
import { retireInboxProjectSuggestionsMigration } from "./124_retire_inbox_project_suggestions.ts";
import { clearInboxChatProjectBindingsMigration } from "./123_clear_inbox_chat_project_bindings.ts";
import { piBrainEventsMigration } from "./122_pi_brain_events.ts";
import { deliveryRangeIndexMigration } from "./121_delivery_range_index.ts";
import { appHiddenDeliveriesMigration } from "./120_app_hidden_deliveries.ts";
import { sessionHookReplacementsMigration } from "./119_session_hook_replacements.ts";
import { sessionContinuationsMigration } from "./118_session_continuations.ts";
import { appPushOfflineGraceMigration } from "./117_app_push_offline_grace.ts";
import { projectionPayloadRefIndexMigration } from "./116_projection_payload_ref_index.ts";
import { appPushMigration } from "./114_app_push.ts";
import { externalAgentSessionsMigration } from "./115_external_agent_sessions.ts";
import { appRunsMigration } from "./113_app_runs.ts";
import { appDevicesMigration } from "./112_app_devices.ts";
import { guardianInboxActiveIndexMigration } from "./094_guardian_inbox_active_index.ts";
import { piMemoryInferredMigration } from "./095_pi_memory_inferred.ts";
import { inboxDomainMigration } from "./096_inbox_domain.ts";
import { sourcePluginsMigration } from "./097_source_plugins.ts";
import { sourcePluginDeliveryMigration } from "./098_source_plugin_delivery.ts";
import { inboxReplyShadowMigration } from "./099_inbox_reply_shadow.ts";
import { inboxAutonomyRulesMigration } from "./100_inbox_autonomy_rules.ts";
import { piRemindersMigration } from "./101_pi_reminders.ts";
import { remoteRunsMigration } from "./093_remote_runs.ts";
import { remoteNodesMigration } from "./092_remote_nodes.ts";
import { hotPathReadIndexesMigration } from "./091_hot_path_read_indexes.ts";
import { piCredentialSourceMigration } from "./090_pi_credential_source.ts";
import { runtimeActivityIndexesMigration } from "./089_runtime_activity_indexes.ts";
import { piMemoryReflectionsMigration } from "./088_pi_memory_reflections.ts";
import { runtimeReadIndexesMigration } from "./085_runtime_read_indexes.ts";
import { githubIssueCasesMigration } from "./086_github_issue_cases.ts";
import { baseSchemaMigration } from "./001_base_schema.ts";
import { agentSessionsRuntimeMigration } from "./002_agent_sessions_runtime.ts";
import { piRuntimeMigration } from "./003_pi_runtime.ts";
import { safeGoImportTablesMigration } from "./004_safe_go_import_tables.ts";
import { readPerformanceIndexesMigration } from "./005_read_performance_indexes.ts";
import { piActionGateAuditMigration } from "./006_pi_action_gate_audit.ts";
import { piHeartbeatOrchestratorMigration } from "./007_pi_heartbeat_orchestrator.ts";
import { cronScheduleLayerMigration } from "./008_cron_schedule_layer.ts";
import { skillsRegistryIntentsMigration } from "./009_skills_registry_intents.ts";
import { mcpRegistryEnvelopeMigration } from "./010_mcp_registry_envelope.ts";
import { piReportsMigration } from "./011_pi_reports.ts";
import { piDelegationEnvelopeMigration } from "./012_pi_delegation_envelope.ts";
import { projectPiPolicyMigration } from "./013_project_pi_policy.ts";
import { cronTaskClaimsMigration } from "./014_cron_task_claims.ts";
import { piDelegationSkillIntentsMigration } from "./015_pi_delegation_skill_intents.ts";
import { piDelegationMcpAllowlistMigration } from "./016_pi_delegation_mcp_allowlist.ts";
import { projectPiPolicyAllowlistsMigration } from "./017_project_pi_policy_allowlists.ts";
import { notificationsMigration } from "./018_notifications.ts";
import { executionServiceTierMigration } from "./019_execution_service_tier.ts";
import { issueSupervisorRecoveryMigration } from "./020_issue_supervisor_recovery.ts";
import { externalEventsMigration } from "./021_external_events.ts";
import { externalLinksMigration } from "./022_external_links.ts";
import { imReplyOutboxMigration } from "./023_im_reply_outbox.ts";
import { imReplyOutboxDispatchMigration } from "./024_im_reply_outbox_dispatch.ts";
import { feishuConversationStateMigration } from "./025_feishu_conversation_state.ts";
import { feishuProjectSelectionMigration } from "./026_feishu_project_selection.ts";
import { piApprovalRequestsMigration } from "./027_pi_approval_requests.ts";
import { piGuardianRuntimeMigration } from "./028_pi_guardian_runtime.ts";
import { piIssueCompletionWatchesMigration } from "./029_pi_issue_completion_watches.ts";
import { removeLegacyNotificationSettingsMigration } from "./030_remove_legacy_notification_settings.ts";
import { clearFeishuPiConversationProjectsMigration } from "./031_clear_feishu_pi_conversation_projects.ts";
import { assistantToolRegistryMigration } from "./032_assistant_tool_registry.ts";
import { contextBundlesMigration } from "./033_context_bundles.ts";
import { intakeRunsMigration } from "./034_intake_runs.ts";
import { piAutomationsMigration } from "./035_pi_automations.ts";
import { piAutomationSchedulerMigration } from "./036_pi_automation_scheduler.ts";
import { piActionProposalsMigration } from "./037_pi_action_proposals.ts";
import { piMemoryStoreMetadataMigration } from "./038_pi_memory_store_metadata.ts";
import { piMcpDiscoveryMigration } from "./039_pi_mcp_discovery.ts";
import { eventSummaryProjectionMigration } from "./040_event_summary_projection.ts";
import { workLedgerSchemaMigration } from "./041_work_ledger_schema.ts";
import { runAttemptRelationsMigration } from "./042_run_attempt_relations.ts";
import { trackerUpdateOutboxMigration } from "./043_tracker_update_outbox.ts";
import { attentionCommandEventsMigration } from "./044_attention_command_events.ts";
import { automationModelMigration } from "./045_automation_model.ts";
import { automationSchedulerMigration } from "./046_automation_scheduler.ts";
import { gitProviderEventsMigration } from "./047_git_provider_events.ts";
import { trackerIssueSyncMigration } from "./048_tracker_issue_sync.ts";
import { automationExecutionLinksMigration } from "./049_automation_execution_links.ts";
import { automationWatchesMigration } from "./050_automation_watches.ts";
import { removeProductionFixturesMigration } from "./051_remove_production_fixtures.ts";
import { consolidatePiDecisionLayersMigration } from "./052_consolidate_pi_decision_layers.ts";
import { dropLegacyAutomationTablesMigration } from "./053_drop_legacy_automation_tables.ts";
import { compactEventSummaryProjectionMigration } from "./054_compact_event_summary_projection.ts";
import { collapsePiAgentsToSupervisorMigration } from "./055_collapse_pi_agents_to_supervisor.ts";
import { issueLogModeMigration } from "./056_issue_log_mode.ts";
import { issueDependencyAndRunGitBaselineMigration } from "./057_issue_dependency_and_run_git_baseline.ts";
import { dropIssueTemplatesMigration } from "./058_drop_issue_templates.ts";
import { piAutomaticTakeoverMigration } from "./059_pi_automatic_takeover.ts";
import { mcpApprovalPolicyMigration } from "./060_mcp_approval_policy.ts";
import { projectMandatoryTakeoverMigration } from "./061_project_mandatory_takeover.ts";
import { reusablePiMemoryMigration } from "./062_reusable_pi_memory.ts";
import { piOwnedIssueLifecycleMigration } from "./064_pi_owned_issue_lifecycle.ts";
import { piPersonaMigration } from "./063_pi_persona.ts";
import { piSoulMigration } from "./102_pi_soul.ts";
import { piContactBriefsMigration } from "./103_pi_contact_briefs.ts";
import { piMemoryImportCandidatesMigration } from "./104_pi_memory_import_candidates.ts";
import { inboxManualQueueMigration } from "./106_inbox_manual_queue.ts";
import { inboxTriageAnnotationsMigration } from "./105_inbox_triage_annotations.ts";
import { inboxDirectChatLabelsMigration } from "./107_inbox_direct_chat_labels.ts";
import { projectProfilesMigration } from "./108_project_profiles.ts";
import { inboxOwnLineAndSystemAccountsMigration } from "./109_inbox_own_line_and_system_accounts.ts";
import { inboxPersonDirectoryMigration } from "./110_inbox_person_directory.ts";
import { piBriefReadMigration } from "./111_pi_brief_read.ts";
import { unlimitedProjectRecoveryBudgetMigration } from "./065_unlimited_project_recovery_budget.ts";
import { piContextMemoryAuthorityMigration } from "./066_pi_context_memory_authority.ts";
import { compactEventSummaryCreatedAtMigration } from "./067_compact_event_summary_created_at.ts";
import { builtinExecutorProfilesMigration } from "./068_builtin_executor_profiles.ts";
import { builtinPiExecutorProfileMigration } from "./069_builtin_pi_executor_profile.ts";
import { imConversationStateMigration } from "./070_im_conversation_state.ts";
import { imConversationStateBackfillMigration } from "./070a_im_conversation_state_backfill.ts";
import { imInteractionBindingsMigration } from "./071_im_interaction_bindings.ts";
import { imProjectSelectionsBackfillMigration } from "./071a_im_project_selections_backfill.ts";
import { imInteractionBindingConstraintsMigration } from "./072_im_interaction_binding_constraints.ts";
import { imInteractionResolutionLeaseMigration } from "./073_im_interaction_resolution_lease.ts";
import { imOutboundDedupeMigration } from "./074_im_outbound_dedupe.ts";
import { issueEventQueryIndexesMigration } from "./075_issue_event_query_indexes.ts";
import { runRevisionIssueScopeInvariantMigration } from "./076_run_revision_issue_scope_invariant.ts";
import { piActionEventConnectorTestIndexMigration } from "./077_pi_action_event_connector_test_index.ts";
import { builtinQoderExecutorProfileMigration } from "./078_builtin_qoder_executor_profile.ts";
import { schedulerPerformanceIndexesMigration } from "./079_scheduler_performance_indexes.ts";
import { executionPolicyJsonMigration } from "./080_execution_policy_json.ts";
import { telegramChannelRuntimeMigration } from "./081_telegram_channel_runtime.ts";
import { imContextLifecycleMigration } from "./082_im_context_lifecycle.ts";
import { attentionActionRecentIndexMigration } from "./083_attention_action_recent_index.ts";
import { supervisorNaturalInstructionsMigration } from "./084_supervisor_natural_instructions.ts";
import { piMemoryHistoryMigration } from "./087_pi_memory_history.ts";

export const migrations = [
  baseSchemaMigration,
  agentSessionsRuntimeMigration,
  piRuntimeMigration,
  safeGoImportTablesMigration,
  readPerformanceIndexesMigration,
  piActionGateAuditMigration,
  piHeartbeatOrchestratorMigration,
  cronScheduleLayerMigration,
  skillsRegistryIntentsMigration,
  mcpRegistryEnvelopeMigration,
  piReportsMigration,
  piDelegationEnvelopeMigration,
  projectPiPolicyMigration,
  cronTaskClaimsMigration,
  piDelegationSkillIntentsMigration,
  piDelegationMcpAllowlistMigration,
  projectPiPolicyAllowlistsMigration,
  notificationsMigration,
  executionServiceTierMigration,
  issueSupervisorRecoveryMigration,
  externalEventsMigration,
  externalLinksMigration,
  imReplyOutboxMigration,
  imReplyOutboxDispatchMigration,
  feishuConversationStateMigration,
  feishuProjectSelectionMigration,
  piApprovalRequestsMigration,
  piGuardianRuntimeMigration,
  piIssueCompletionWatchesMigration,
  removeLegacyNotificationSettingsMigration,
  clearFeishuPiConversationProjectsMigration,
  assistantToolRegistryMigration,
  contextBundlesMigration,
  intakeRunsMigration,
  piAutomationsMigration,
  piAutomationSchedulerMigration,
  piActionProposalsMigration,
  piMemoryStoreMetadataMigration,
  piMcpDiscoveryMigration,
  eventSummaryProjectionMigration,
  workLedgerSchemaMigration,
  runAttemptRelationsMigration,
  trackerUpdateOutboxMigration,
  attentionCommandEventsMigration,
  automationModelMigration,
  automationSchedulerMigration,
  gitProviderEventsMigration,
  trackerIssueSyncMigration,
  automationExecutionLinksMigration,
  automationWatchesMigration,
  removeProductionFixturesMigration,
  consolidatePiDecisionLayersMigration,
  dropLegacyAutomationTablesMigration,
  compactEventSummaryProjectionMigration,
  collapsePiAgentsToSupervisorMigration,
  issueLogModeMigration,
  issueDependencyAndRunGitBaselineMigration,
  dropIssueTemplatesMigration,
  piAutomaticTakeoverMigration,
  mcpApprovalPolicyMigration,
  projectMandatoryTakeoverMigration,
  reusablePiMemoryMigration,
  piPersonaMigration,
  piOwnedIssueLifecycleMigration,
  unlimitedProjectRecoveryBudgetMigration,
  piContextMemoryAuthorityMigration,
  compactEventSummaryCreatedAtMigration,
  builtinExecutorProfilesMigration,
  builtinPiExecutorProfileMigration,
  imConversationStateMigration,
  imConversationStateBackfillMigration,
  imInteractionBindingsMigration,
  imProjectSelectionsBackfillMigration,
  imInteractionBindingConstraintsMigration,
  imInteractionResolutionLeaseMigration,
  imOutboundDedupeMigration,
  issueEventQueryIndexesMigration,
  runRevisionIssueScopeInvariantMigration,
  piActionEventConnectorTestIndexMigration,
  builtinQoderExecutorProfileMigration,
  schedulerPerformanceIndexesMigration,
  executionPolicyJsonMigration,
  telegramChannelRuntimeMigration,
  imContextLifecycleMigration,
  attentionActionRecentIndexMigration,
  supervisorNaturalInstructionsMigration,
  runtimeReadIndexesMigration,
  githubIssueCasesMigration,
  piMemoryHistoryMigration,
  piMemoryReflectionsMigration,
  runtimeActivityIndexesMigration,
  piCredentialSourceMigration,
  hotPathReadIndexesMigration,
  remoteNodesMigration,
  remoteRunsMigration,
  guardianInboxActiveIndexMigration,
  piMemoryInferredMigration,
  inboxDomainMigration,
  sourcePluginsMigration,
  sourcePluginDeliveryMigration,
  inboxReplyShadowMigration,
  inboxAutonomyRulesMigration,
  piRemindersMigration,
  piSoulMigration,
  piContactBriefsMigration,
  piMemoryImportCandidatesMigration,
  inboxTriageAnnotationsMigration,
  inboxManualQueueMigration,
  inboxDirectChatLabelsMigration,
  projectProfilesMigration,
  inboxOwnLineAndSystemAccountsMigration,
  inboxPersonDirectoryMigration,
  piBriefReadMigration,
  appDevicesMigration,
  appRunsMigration,
  appPushMigration,
  externalAgentSessionsMigration,
  projectionPayloadRefIndexMigration,
  appPushOfflineGraceMigration,
  sessionContinuationsMigration,
  sessionHookReplacementsMigration,
  appHiddenDeliveriesMigration,
  deliveryRangeIndexMigration,
  piBrainEventsMigration,
  clearInboxChatProjectBindingsMigration,
  retireInboxProjectSuggestionsMigration,
  contactUnlimitedMigration,
  inboxAutonomyUnlimitedMigration,
  proactiveUnlimitedMigration,
  piMemoryImportMachineMigration,
  agentTurnsMigration,
  desktopTurnSequenceMigration,
  agentTurnProgressMigration,
  piMemoryRecentSocialMigration,
  piMemoryDigestMigration,
  piMemoryCandidatesMigration,
  scheduleKindsMigration,
  piSkillBusinessMigration,
  ownSessionSummariesMigration,
  builtinAntigravityExecutorProfileMigration,
  appMessageCardRefsMigration,
  appMessageAttachmentsMigration,
  mcpInstanceGrantsMigration,
  mcpOAuthMigration,
  appMessageToolsMigration,
  proposalResolutionMigration,
  handlingCasesMigration,
  standingInstructionsMigration,
  projectNotesMigration,
  ownSessionRemainingMigration,
  mattersMigration,
  memorySubtractionAndFtsMigration,
  behaviorFeedbackMigration,
  memoryReviewSourcesMigration,
  memoryReflectionRolloutCursorMigration,
  matterWaitingPersonMigration,
  appDeviceClientMigration,
  piModelUsageMigration,
  continuationApprovalsMigration,
  matterSessionsMigration,
];
