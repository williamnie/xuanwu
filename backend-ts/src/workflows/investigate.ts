import type { WorkflowVerificationPolicy } from "../domain/evidence/policy.ts";
import {
  workflowManifestRef,
  type WorkflowManifest
} from "./manifest.ts";
import type { WorkflowManifestRegistration } from "./registry.ts";

const INVESTIGATE_WORKFLOW_SOURCE_PATH = "builtin:workflows/investigate@1" as const;
export const INVESTIGATE_STAGE_IDS = ["scope", "reproduce", "root-cause", "report"] as const;
type InvestigateStageID = typeof INVESTIGATE_STAGE_IDS[number];

export const INVESTIGATE_VERIFICATION_POLICY: WorkflowVerificationPolicy = {
  schema_version: 1,
  id: "verification-policy:investigate-read-only",
  revision: 1,
  name: "Investigate read-only observation policy",
  kind_rules: [],
  required_groups: [{
    id: "investigation-observation",
    operator: "all",
    requirements: [{
      id: "audited-read-observation",
      evidence_kinds: ["shell", "test", "http", "browser"],
      scope: "work",
      fact_assertions: [],
      artifact_policy: "ignore"
    }]
  }],
  optional_requirements: [],
  risk_overrides: []
};

export const INVESTIGATE_WORKFLOW_MANIFEST: WorkflowManifest = {
  schema_version: "xuanwu.workflow-manifest.v1",
  id: "workflow:investigate",
  revision: 1,
  name: "Investigate",
  description: "Read-only scoping, reproduction, root-cause analysis, Evidence collection, and bounded handoff reporting.",
  stages: [
    stage("scope", "Scope the investigation", "reporter", [
      "runner-builtin:project_status",
      "runner-builtin:work_read",
      "runner-builtin:run_read",
      "runner-builtin:issue_read",
      "runner-builtin:issue_execution_status",
      "runner-builtin:session_read_summary"
    ]),
    stage("reproduce", "Reproduce without mutation", "executor", [
      "runner-builtin:read",
      "runner-builtin:grep",
      "runner-builtin:find",
      "runner-builtin:ls",
      "runner-builtin:repo_tree",
      "runner-builtin:repo_search",
      "runner-builtin:repo_read_excerpt",
      "http-readonly:url_fetch"
    ]),
    stage("root-cause", "Establish the root cause", "executor", [
      "runner-builtin:read",
      "runner-builtin:grep",
      "runner-builtin:find",
      "runner-builtin:ls",
      "runner-builtin:repo_tree",
      "runner-builtin:repo_search",
      "runner-builtin:repo_read_excerpt",
      "runner-builtin:work_read",
      "runner-builtin:run_read",
      "runner-builtin:issue_read",
      "runner-builtin:issue_execution_status",
      "runner-builtin:session_read_summary",
      "http-readonly:url_fetch"
    ]),
    stage("report", "Produce the handoff report", "reporter", [
      "runner-builtin:work_read",
      "runner-builtin:run_read",
    ])
  ]
};

export const INVESTIGATE_WORKFLOW_REF = workflowManifestRef(INVESTIGATE_WORKFLOW_MANIFEST);

export function investigateWorkflowRegistryContributions(): {
  manifests: WorkflowManifestRegistration[];
  verification_policies: WorkflowVerificationPolicy[];
} {
  return {
    manifests: [{
      manifest: structuredClone(INVESTIGATE_WORKFLOW_MANIFEST),
      source_path: INVESTIGATE_WORKFLOW_SOURCE_PATH
    }],
    verification_policies: [structuredClone(INVESTIGATE_VERIFICATION_POLICY)]
  };
}

function stage(
  id: InvestigateStageID,
  name: string,
  role: "reporter" | "executor",
  allowedTools: string[]
): WorkflowManifest["stages"][number] {
  return {
    id,
    name,
    agent: { role, required_skill_ids: [] },
    permissions: {
      max_tool_permission: "read",
      allowed_tools: allowedTools,
      allowed_actions: []
    },
    verification_policy_ref: "verification-policy:investigate-read-only@1",
    retry: { max_attempts: 1, backoff_seconds: [] },
    approval: { mode: "none" },
    handoff: {
      mode: "local_changes",
      project_override_modes: ["local_changes"]
    }
  };
}
