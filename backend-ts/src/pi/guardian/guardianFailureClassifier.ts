import type { ProviderErrorCategory } from "../supervisor/providerErrorParser.ts";
import {
  classifyRecoveryDiagnosis,
  type RecoveryFailureClass
} from "../supervisor/recoveryDiagnosis.ts";

const GUARDIAN_SIGNAL_SEVERITIES = ["info", "watch", "actionable", "urgent"] as const;

export type GuardianSignalSeverity = typeof GUARDIAN_SIGNAL_SEVERITIES[number];
type GuardianFailureClass = RecoveryFailureClass;
type GuardianFailureClassifierInput = {
  diagnosisCode?: string;
  message?: string;
  providerErrorCategory?: ProviderErrorCategory | string;
  status?: string;
};
export type GuardianFailureClassification = {
  diagnosis_code: string;
  evidence: string[];
  failure_class: GuardianFailureClass;
  reason: string;
  severity: GuardianSignalSeverity;
};

export function classifyGuardianFailure(input: GuardianFailureClassifierInput): GuardianFailureClassification {
  const classified = classifyRecoveryDiagnosis({
    diagnosisCode: input.diagnosisCode,
    providerErrorCategory: input.providerErrorCategory,
    status: input.status
  });
  return {
    diagnosis_code: classified.diagnosis_code,
    evidence: classified.evidence,
    failure_class: classified.failure_class,
    reason: classified.reason,
    severity: classified.severity
  };
}
