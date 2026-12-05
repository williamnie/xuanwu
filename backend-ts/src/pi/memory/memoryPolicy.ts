import { containsSecretLikeValue, redactionRegistry } from "../../security/redactionRegistry.ts";
import { parseMemoryExperience } from "./memoryExperience.ts";
import { cleanString } from "../../util/values.ts";

const SENSITIVE_MEMORY_ERROR = "memory content contains sensitive data";
const SENSITIVE_LINE_MARKERS = [
  "authorization:", "auth_token", "auth-token", "bearer ", "api_key=", "api-key=",
  "password=", "secret=", "token=", ".ssh/", "id_rsa", "id_ed25519", "credentials.json",
  "private_key"
];
const SECRET_ASSIGNMENT_PATTERN = /[A-Z0-9_-]*(?:TOKEN|SECRET|PASSWORD|API[_-]?KEY|ACCESS[_-]?KEY)[A-Z0-9_-]*\s*[:=]\s*[^\s,;]+/i;
const BEARER_PATTERN = /Bearer\s+[A-Za-z0-9._~+/=-]+/i;

const REUSABLE_MEMORY_KINDS = [
  "user_preference",
  "project_preference",
  "decision",
  "debugging_pattern",
  "resolution",
  "workflow",
  "constraint"
] as const;

// TD-4 4.1：只有 Inbox 分拣写入的 source_inferred 记忆能用这四种 kind，且它们不能用上面的 7 种。
export const INBOX_INFERRED_KINDS = ["person_fact", "project_fact", "commitment", "episode"] as const;
export type InboxInferredKind = (typeof INBOX_INFERRED_KINDS)[number];
export const INBOX_TRIAGE_SOURCE = "inbox_triage";
// #1076：自动导入使用专门的来源与分类，原分类保留在候选表。
export const AGENT_IMPORT_SOURCE = "agent_memory_import";
export const AGENT_IMPORT_KIND = "agent_memory";
// ADR-XW-0103 §8.5：由导入的笔记提炼出的项目须知，只给任务用。
export const PROJECT_NOTE_SOURCE = "project_notes";
export const PROJECT_NOTE_KIND = "project_note";
// TD-9 4.3：人工逐条选中导入。
export const USER_IMPORT_SOURCE = "user_import";
/** 用户在"告诉 Pi"里亲口说的（personal-agent-experience 5.4）：user_explicit，可以是关于人或项目的事实。 */
export const USER_TELL_SOURCE = "user_tell";
/** v0.4.0 M2.4：用户显式改稿或纠正沉淀的强偏好，只允许 user_explicit 与引擎生成 key。 */
export const BEHAVIOR_FEEDBACK_SOURCE = "behavior_feedback";
// TD-4 第 9 节：受管记忆是放权规则（TD-3）的视图，只有规则同步能改。
export const MANAGED_MEMORY_OWNERS = ["autonomy_rule"] as const;
export type ManagedMemoryOwner = (typeof MANAGED_MEMORY_OWNERS)[number];

// TD-4 4.2：三层展示由 kind 推导，不加列；未列出的旧 kind 返回 ''。
export type MemoryCategory = "fact" | "episode" | "procedure" | "project_note" | "imported" | "";
const MEMORY_CATEGORY_BY_KIND: Record<string, Exclude<MemoryCategory, "">> = {
  user_preference: "fact", project_preference: "fact", constraint: "fact", person_fact: "fact", project_fact: "fact",
  agent_memory: "imported", project_note: "project_note", decision: "episode", episode: "episode", commitment: "episode",
  workflow: "procedure", debugging_pattern: "procedure", resolution: "procedure"
};
export function memoryCategory(kind: string): MemoryCategory {
  return MEMORY_CATEGORY_BY_KIND[cleanString(kind).toLowerCase()] ?? "";
}

type ReusableMemoryKind = (typeof REUSABLE_MEMORY_KINDS)[number];
type ReusableMemoryWrite = {
  authority?: string;
  confidence?: string;
  content: string;
  evidenceRef?: string;
  kind: string;
  memoryKey: string;
  scope: string;
  source?: string;
  userAuthorized?: boolean;
};

export function assertMemoryContentSafe(content: string): void {
  if (containsSensitiveMemoryContent(content)) throw new Error(SENSITIVE_MEMORY_ERROR);
}

export function containsSensitiveMemoryContent(content: string): boolean {
  const text = content.trim();
  if (text === "") return false;
  if (text.split(/\r?\n/).some(sensitiveLine) || SECRET_ASSIGNMENT_PATTERN.test(text) || BEARER_PATTERN.test(text) ||
    containsSecretLikeValue(text) || /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i.test(text) ||
    /(?:password|secret|token|api[_-]?key)["']\s*:\s*["']\S+/i.test(text) ||
    /(?:密码|密钥|令牌)\s*[:=：]\s*\S+/.test(text)) return true;
  try {
    const decoded: unknown = JSON.parse(text);
    if (typeof decoded === "string") return containsSensitiveMemoryContent(decoded);
    if (decoded && typeof decoded === "object") {
      return redactionRegistry.findings(decoded).length > 0 || Object.values(decoded)
        .some((value) => containsSensitiveMemoryContent(typeof value === "string" ? value : JSON.stringify(value)));
    }
  } catch { /* 普通文本与旧记忆仍可读取。 */ }
  return false;
}

export function reusableMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (cleanString(input.content) === "") return "memory content is required";
  if (cleanString(input.source) === INBOX_TRIAGE_SOURCE) return inboxTriageMemoryRejection(input);
  if (cleanString(input.source) === AGENT_IMPORT_SOURCE) {
    if (input.authority !== "source_inferred" || input.kind !== AGENT_IMPORT_KIND) return "agent import requires dedicated inferred memory";
    if (!/^agent\.[a-f0-9]{64}$/.test(input.memoryKey)) return "agent import key must be engine-generated";
    if (input.confidence === "low") return "low-confidence observations are not memory";
    if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
    return undefined;
  }
  if (cleanString(input.authority) === "source_inferred") return "only inbox_triage can write source_inferred memory";
  if (cleanString(input.source) === USER_IMPORT_SOURCE) return userImportMemoryRejection(input);
  if (cleanString(input.source) === USER_TELL_SOURCE) return userTellMemoryRejection(input);
  if (cleanString(input.source) === BEHAVIOR_FEEDBACK_SOURCE) return behaviorFeedbackMemoryRejection(input);
  if (!isReusableMemoryKind(input.kind)) return "memory kind is not reusable";
  if (!validMemoryKey(input.memoryKey)) return "memory_key must be a stable lowercase identifier";
  if (cleanString(input.confidence) === "low") return "low-confidence observations are not memory";
  if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
  if (transientStatusSnapshot(input.content) &&
    (managerSource(input.source) || !reusableExperienceContent(input.kind, input.content))) {
    return "current Work/Run/Issue status snapshots are not memory";
  }
  if (managerSource(input.source)) return managerMemoryRejection(input);
  if (normalChatSource(input.source)) {
    return input.userAuthorized === true ? undefined : "normal chat memory requires an explicit user statement";
  }
  if (["approved_memory_action", "manual_settings"].includes(cleanString(input.source))) {
    return input.userAuthorized === true ? undefined : "memory action requires explicit approval";
  }
  return "this runtime source cannot create durable memory";
}

export function retrievableMemoryKind(kind: string): boolean {
  const normalized = cleanString(kind).toLowerCase();
  return normalized === AGENT_IMPORT_KIND || normalized === PROJECT_NOTE_KIND || isReusableMemoryKind(normalized) || isInboxInferredKind(normalized) || LEGACY_REUSABLE_KINDS.has(normalized);
}

export function isInboxInferredKind(kind: string): kind is InboxInferredKind {
  return (INBOX_INFERRED_KINDS as readonly string[]).includes(cleanString(kind));
}

// TD-4 第 10 节：Inbox 分拣是唯一不经审批写长期记忆的外部来源，只能写 source_inferred。
function inboxTriageMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (cleanString(input.authority) !== "source_inferred") return "inbox_triage memory authority must be source_inferred";
  if (!isInboxInferredKind(input.kind)) return "inbox_triage memory kind must be person_fact, project_fact, commitment or episode";
  // memory_key 由引擎生成（inferredMemory.ts），模型不能自选 key 去撞已有记忆。
  if (!INBOX_INFERRED_KEY_PATTERN.test(cleanString(input.memoryKey)) || !cleanString(input.memoryKey).startsWith(`inbox.${input.kind}.`)) {
    return "inbox_triage memory_key must be engine-generated";
  }
  if (cleanString(input.confidence) === "low") return "low-confidence observations are not memory";
  if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
  if (transientStatusSnapshot(input.content)) return "current Work/Run/Issue status snapshots are not memory";
  return undefined;
}

// TD-9 4.3：从别的 agent 的记忆导入，只能是用户逐条选中的；kind 在 7 种 + 三种事实 / 情景 kind 内。
// memory_key 由导入流程生成（import.<origin>.<12 位 hex>），origin 含下划线，所以不走 validMemoryKey。
// 不套用"当前状态快照"规则：内容是用户逐条看过的；检索时 retrievableMemoryContent 仍会过滤快照。
function userImportMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (input.userAuthorized !== true) return "imported memory requires the user to select each item";
  if (!["", "user_explicit"].includes(cleanString(input.authority))) return "imported memory authority must be user_explicit";
  if (!isReusableMemoryKind(input.kind) && !USER_IMPORT_EXTRA_KINDS.has(cleanString(input.kind))) return "memory kind is not importable";
  if (!USER_IMPORT_KEY_PATTERN.test(cleanString(input.memoryKey))) return "imported memory_key must be import.<origin>.<hash>";
  if (cleanString(input.confidence) === "low") return "low-confidence observations are not memory";
  if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
  return undefined;
}

export function retrievableMemoryContent(kind: string, content: string): boolean {
  return !transientStatusSnapshot(content) || reusableExperienceContent(kind, content);
}

export function transientStatusSnapshot(content: string): boolean {
  const text = content.trim();
  try {
    const decoded: unknown = JSON.parse(text);
    if (typeof decoded === "string") return transientStatusSnapshot(decoded);
    if (decoded && typeof decoded === "object") {
      return Object.values(decoded).some((value) => transientStatusSnapshot(typeof value === "string" ? value : JSON.stringify(value)));
    }
  } catch { /* 旧版纯文本不要求 JSON。 */ }
  return STATUS_SNAPSHOT_PATTERNS.some((pattern) => pattern.test(text));
}

function managerMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (!EXPERIENCE_MEMORY_KINDS.has(cleanString(input.kind).toLowerCase())) {
    return "manager cycles may remember only reusable debugging patterns or resolutions";
  }
  if (cleanString(input.scope) !== "project") return "automatic experience memory must be project-scoped";
  if (!["", "medium", "high"].includes(cleanString(input.confidence))) return "automatic experience confidence must be medium or high";
  if (parseMemoryExperience(input.content)?.outcome === "diagnosis_only" && input.kind !== "debugging_pattern") {
    return "diagnosis-only experience cannot claim a successful resolution";
  }
  return parseMemoryExperience(input.content) ? undefined : "automatic experience requires structured content schema_version=1";
}

function reusableExperienceContent(kind: string, value: string): boolean {
  if (!EXPERIENCE_MEMORY_KINDS.has(cleanString(kind).toLowerCase())) return false;
  const content = value.trim();
  return ROOT_CAUSE_PATTERN.test(content) && RESOLUTION_PATTERN.test(content);
}

function isReusableMemoryKind(kind: string): kind is ReusableMemoryKind {
  return (REUSABLE_MEMORY_KINDS as readonly string[]).includes(cleanString(kind).toLowerCase());
}

function validMemoryKey(value: string): boolean {
  return /^[a-z0-9][a-z0-9._:/-]{2,119}$/.test(cleanString(value));
}

function managerSource(source: string | undefined): boolean {
  return ["pi_manager_cycle", "pi_memory_reflection"].includes(cleanString(source));
}

function normalChatSource(source: string | undefined): boolean {
  return ["feishu_runner_chat", "telegram_runner_chat", "runner_chat"].includes(cleanString(source));
}

const INBOX_INFERRED_KEY_PATTERN = /^inbox\.(?:person_fact|project_fact|commitment|episode)\.[a-f0-9]{12}\.[a-f0-9]{16}$/;
// "告诉 Pi"：用户亲口说的一句话。key 由引擎生成（tell.<kind>.<12 位 hex>），只允许 user_explicit。
function userTellMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (input.userAuthorized !== true) return "told memory requires the user's own statement";
  if (cleanString(input.authority) !== "user_explicit") return "told memory authority must be user_explicit";
  if (!isReusableMemoryKind(input.kind) && !USER_IMPORT_EXTRA_KINDS.has(cleanString(input.kind))) return "memory kind is not allowed";
  if (!/^tell\.[a-z_]+\.[a-f0-9]{12}$/.test(cleanString(input.memoryKey))) return "told memory_key must be tell.<kind>.<hash>";
  if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
  return undefined;
}

const BEHAVIOR_FEEDBACK_KINDS = new Set(["user_preference", "project_preference", "workflow", "constraint"]);
// M2.4：用户显式改稿或纠正沉淀的强偏好。key 由引擎生成（feedback.<kind>.<12 位 hex>），只允许 user_explicit。
function behaviorFeedbackMemoryRejection(input: ReusableMemoryWrite): string | undefined {
  if (input.userAuthorized !== true) return "behavior feedback memory requires an explicit user action";
  if (cleanString(input.authority) !== "user_explicit") return "behavior feedback memory authority must be user_explicit";
  if (!BEHAVIOR_FEEDBACK_KINDS.has(cleanString(input.kind))) return "behavior feedback memory kind is not allowed";
  if (!/^feedback\.[a-z_]+\.[a-f0-9]{12}$/.test(cleanString(input.memoryKey))) return "behavior feedback memory_key must be feedback.<kind>.<hash>";
  if (containsSensitiveMemoryContent(input.content)) return SENSITIVE_MEMORY_ERROR;
  if (transientStatusSnapshot(input.content)) return "current Work/Run/Issue status snapshots are not memory";
  return undefined;
}

const USER_IMPORT_KEY_PATTERN = /^import\.(?:codex|claude_code)\.[a-f0-9]{12}$/;
const USER_IMPORT_EXTRA_KINDS = new Set(["person_fact", "project_fact", "episode"]);
const EXPERIENCE_MEMORY_KINDS = new Set(["debugging_pattern", "resolution"]);
const LEGACY_REUSABLE_KINDS = new Set([
  "preference", "project_policy", "project_policy_memory", "skill_policy", "source_project_hint"
]);
const ROOT_CAUSE_PATTERN = /(?:root cause|根因|原因|caused by|because)/i;
const RESOLUTION_PATTERN = /(?:fix|fixed|修复|解决|处理方式|verification|verified|验证|复验|test)/i;
const STATUS_SNAPSHOT_PATTERNS = [
  // 时间词也可用于“读取当前业务规格”等稳定经验，必须匹配实际状态表达。
  /(?:current status|manager cycle observation)/i,
  /(?:当前|截至|本次|本轮|现在|today|currently|current)\s*(?:issue|work|run|任务)\s*(?:#?\d+\s*)?(?:(?:is|are|was|were)\s+|状态[为是：:]?\s*)?(?:done\b|failed\b|cancelled\b|triage\b|todo\b|in_progress\b|needs_user\b|失败|已完成|已取消|等待人工|运行中|进行中|待处理)/i,
  /(?:status_counts|unfinished_total|active pi_manager sessions)/i,
  /(?:全部终态|没有未完成|无未完成|all terminal|no unfinished|all (?:issues|works?) (?:are |were )?done)/i,
  /(?:issue|work|run|任务)\s*#?\d+[^\n]{0,48}(?:done|failed|cancelled|triage|todo|in_progress|needs_user|失败|已完成|已取消)/i,
  /(?:done|failed|cancelled|triage|todo|in_progress|needs_user)\s*[=:]\s*\d+/i,
  /(?:queue|queued|队列|排队)[^\n]{0,24}(?:\b\d+\b|为空|空了|empty)/i
];

function sensitiveLine(line: string): boolean {
  const lower = line.toLowerCase();
  return SENSITIVE_LINE_MARKERS.some((marker) => lower.includes(marker));
}
