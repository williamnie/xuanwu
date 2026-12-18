import { bt } from "../../i18n/text.ts";
/**
 * TD-10 第 2 节：项目名片的字段与状态机（纯函数，不读写数据库）。
 *
 * - inferred 未确认：Pi 起草可直接替换；
 * - confirmed：用户原样确认或改过；之后起草的不同值只进 suggestion，由用户"采用 / 忽略"。
 */
export const PROFILE_FIELD_IDS = ["summary", "aliases", "repo_url", "domains", "environments", "people", "notes"] as const;
export type ProfileFieldId = typeof PROFILE_FIELD_IDS[number];

export type ProfileEnvironment = { name: string; url: string; deploy: string };
export type ProfilePerson = { name: string; role: string };
export type ProfileValue = string | string[] | ProfileEnvironment[] | ProfilePerson[];

export type ProfileEvidenceRef = { kind: "repo" | "memory" | "import" | "inbox"; label: string; ref: string };
export type ProfileConfidence = "high" | "medium" | "low";

export type ProfileFieldState = {
  value: ProfileValue;
  origin: "inferred" | "user";
  confirmed: boolean;
  confidence: ProfileConfidence;
  evidence: ProfileEvidenceRef[];
  suggestion: { value: ProfileValue; confidence: ProfileConfidence; evidence: ProfileEvidenceRef[]; at: string } | null;
  updated_at: string;
};

export type ProfileFields = Record<ProfileFieldId, ProfileFieldState>;

const KIND: Record<ProfileFieldId, "text" | "list" | "environments" | "people"> = {
  summary: "text", aliases: "list", repo_url: "text", domains: "list", environments: "environments", people: "people", notes: "text"
};

export function isProfileField(value: string): value is ProfileFieldId {
  return (PROFILE_FIELD_IDS as readonly string[]).includes(value);
}

export function emptyValue(field: ProfileFieldId): ProfileValue {
  return KIND[field] === "text" ? "" : [];
}

export function emptyField(field: ProfileFieldId): ProfileFieldState {
  return { value: emptyValue(field), origin: "inferred", confirmed: false, confidence: "low", evidence: [], suggestion: null, updated_at: "" };
}

export function emptyFields(): ProfileFields {
  return Object.fromEntries(PROFILE_FIELD_IDS.map((field) => [field, emptyField(field)])) as ProfileFields;
}

const str = (value: unknown, max = 500): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** 把任意输入整理成字段允许的形状；非法部分丢掉。列表去重，最多 20 项。 */
export function normalizeValue(field: ProfileFieldId, raw: unknown): ProfileValue {
  const kind = KIND[field];
  if (kind === "text") return str(raw, field === "notes" ? 2000 : 500);
  const list = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? raw.split(/[\n,，、]/) : [];
  if (kind === "list") {
    return [...new Set(list.map((item) => str(item, 200)).filter(Boolean))].slice(0, 20);
  }
  if (kind === "environments") {
    const items = list.map((item) => {
      const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return { name: str(record.name, 40), url: str(record.url, 300), deploy: str(record.deploy, 500) };
    }).filter((item) => item.name !== "");
    return dedupeBy(items, (item) => item.name.toLowerCase()).slice(0, 20);
  }
  const people = list.map((item) => {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    return { name: str(record.name, 80), role: str(record.role, 200) };
  }).filter((item) => item.name !== "");
  return dedupeBy(people, (item) => item.name).slice(0, 20);
}

function dedupeBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => { const k = key(item); if (seen.has(k)) return false; seen.add(k); return true; });
}

export function isEmptyValue(value: ProfileValue): boolean {
  return Array.isArray(value) ? value.length === 0 : value.trim() === "";
}

export function sameValue(a: ProfileValue, b: ProfileValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const CONFIDENCE = new Set(["high", "medium", "low"]);
export function normalizeConfidence(value: unknown): ProfileConfidence {
  return typeof value === "string" && CONFIDENCE.has(value) ? value as ProfileConfidence : "medium";
}

/** 读库时的容错：缺字段补空，坏数据按空处理。 */
export function normalizeFields(raw: unknown): ProfileFields {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const fields = emptyFields();
  for (const field of PROFILE_FIELD_IDS) {
    const item = source[field];
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const suggestion = record.suggestion && typeof record.suggestion === "object" ? record.suggestion as Record<string, unknown> : null;
    fields[field] = {
      value: normalizeValue(field, record.value),
      origin: record.origin === "user" ? "user" : "inferred",
      confirmed: record.confirmed === true,
      confidence: normalizeConfidence(record.confidence),
      evidence: normalizeEvidence(record.evidence),
      suggestion: suggestion ? {
        value: normalizeValue(field, suggestion.value), confidence: normalizeConfidence(suggestion.confidence),
        evidence: normalizeEvidence(suggestion.evidence), at: str(suggestion.at, 40)
      } : null,
      updated_at: str(record.updated_at, 40)
    };
  }
  return fields;
}

const EVIDENCE_KINDS = new Set(["repo", "memory", "import", "inbox"]);
export function normalizeEvidence(raw: unknown): ProfileEvidenceRef[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const record = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const kind = typeof record.kind === "string" && EVIDENCE_KINDS.has(record.kind) ? record.kind as ProfileEvidenceRef["kind"] : "repo";
    return { kind, label: str(record.label, 200), ref: str(record.ref, 300) };
  }).filter((item) => item.label !== "").slice(0, 12);
}

export type DraftedField = { value: ProfileValue; confidence: ProfileConfidence; evidence: ProfileEvidenceRef[] };

/**
 * 起草结果并入现有名片（TD-10 第 3 节合并规则）：未确认字段直接替换；已确认字段值不同则写 suggestion；
 * 起草没给（空值）的字段保持原样。返回新字段与改动过的字段名。
 */
export function mergeDraft(current: ProfileFields, drafted: Partial<Record<ProfileFieldId, DraftedField>>, at: string): { fields: ProfileFields; changed: ProfileFieldId[] } {
  const fields = structuredClone(current);
  const changed: ProfileFieldId[] = [];
  for (const field of PROFILE_FIELD_IDS) {
    const next = drafted[field];
    if (!next || isEmptyValue(next.value)) continue;
    const state = fields[field];
    if (state.confirmed) {
      if (sameValue(state.value, next.value)) {
        if (state.suggestion) { state.suggestion = null; changed.push(field); }
        continue;
      }
      state.suggestion = { value: next.value, confidence: next.confidence, evidence: next.evidence, at };
      changed.push(field);
      continue;
    }
    if (sameValue(state.value, next.value) && state.confidence === next.confidence) continue;
    fields[field] = { value: next.value, origin: "inferred", confirmed: false, confidence: next.confidence, evidence: next.evidence, suggestion: null, updated_at: at };
    changed.push(field);
  }
  return { fields, changed };
}

/** 用户改值：记为 user 并确认，清掉建议。 */
export function editField(fields: ProfileFields, field: ProfileFieldId, raw: unknown, at: string): ProfileFields {
  const next = structuredClone(fields);
  next[field] = { ...next[field], value: normalizeValue(field, raw), origin: "user", confirmed: true, confidence: "high", suggestion: null, updated_at: at };
  return next;
}

/** 用户原样确认 Pi 推断的值。 */
export function confirmField(fields: ProfileFields, field: ProfileFieldId, at: string): ProfileFields {
  const next = structuredClone(fields);
  next[field] = { ...next[field], confirmed: true, updated_at: at };
  return next;
}

/** 采用或忽略 Pi 对已确认字段的建议。采用后仍算用户确认。 */
export function resolveSuggestion(fields: ProfileFields, field: ProfileFieldId, action: "accept" | "dismiss", at: string): ProfileFields {
  const next = structuredClone(fields);
  const suggestion = next[field].suggestion;
  if (!suggestion) return next;
  next[field] = action === "accept"
    ? { ...next[field], value: suggestion.value, evidence: suggestion.evidence, confirmed: true, suggestion: null, updated_at: at }
    : { ...next[field], suggestion: null, updated_at: at };
  return next;
}

/** 分拣上下文里的一行名片摘要：｜别名 …｜域名 …｜相关的人 …｜简介。推断字段后缀「（推断）」。
 * 已确认的 aliases / people 若有高置信度新建议（suggestion），将其中的新增项追加供分拣参考，不覆盖用户确认值。
 */
export function profileSummaryLine(fields: ProfileFields | undefined): string {
  if (!fields) return "";
  const parts: string[] = [];
  const mark = (state: ProfileFieldState) => (state.confirmed ? "" : bt("b.pi.projectProfile.profileFields.1"));
  const sep = bt("b.pi.projectProfile.profileFields.2");
  const inferred = bt("b.pi.projectProfile.profileFields.1");
  // 已确认字段的高置信度新建议只是参考：追加在确认值后面并单独标「（推断）」，不冒充用户确认过的值。
  const extras = <T>(state: ProfileFieldState, base: T[], keyOf: (item: T) => string): T[] => {
    if (!state.confirmed || state.suggestion?.confidence !== "high") return [];
    const seen = new Set(base.map((item) => keyOf(item).toLowerCase()));
    const added: T[] = [];
    for (const item of state.suggestion.value as T[]) {
      const key = keyOf(item).toLowerCase();
      if (!seen.has(key)) { seen.add(key); added.push(item); }
    }
    return added;
  };
  const joined = (base: string[], added: string[], limit: number, baseMark: string) => {
    const shownBase = base.slice(0, limit);
    const shownAdded = added.slice(0, Math.max(0, limit - shownBase.length));
    const head = shownBase.length ? `${shownBase.join(sep)}${baseMark}` : "";
    const tail = shownAdded.length ? `${shownAdded.join(sep)}${inferred}` : "";
    return [head, tail].filter(Boolean).join(sep);
  };
  const list = (field: "aliases" | "domains", label: string, mergeHighSuggestion = false) => {
    const state = fields[field];
    const base = state.value as string[];
    const added = mergeHighSuggestion ? extras(state, base, (item) => item) : [];
    if (base.length || added.length) parts.push(`${label} ${joined(base, added, 10, mark(state))}`);
  };
  list("aliases", bt("b.pi.projectProfile.profileFields.3"), true);
  list("domains", bt("b.pi.projectProfile.profileFields.4"));
  const personText = (p: ProfilePerson) => (p.role ? bt("b.pi.projectProfile.profileFields.5", { name: p.name, role: p.role }) : p.name);
  const basePeople = fields.people.value as ProfilePerson[];
  const addedPeople = extras(fields.people, basePeople, (p) => p.name);
  if (basePeople.length || addedPeople.length) {
    parts.push(bt("b.pi.projectProfile.profileFields.6", {
      value: joined(basePeople.map(personText), addedPeople.map(personText), 8, mark(fields.people)), mark: ""
    }));
  }
  const envs = fields.environments.value as ProfileEnvironment[];
  if (envs.length) parts.push(bt("b.pi.projectProfile.profileFields.7", { value: envs.slice(0, 4).map((e) => e.name).join(bt("b.pi.projectProfile.profileFields.2")), mark: mark(fields.environments) }));
  const summary = fields.summary.value as string;
  if (summary) parts.push(`${summary.slice(0, 80)}${mark(fields.summary)}`);
  return parts.length ? bt("b.pi.projectProfile.profileFields.9", { value: parts.join(bt("b.pi.projectProfile.profileFields.8")) }) : "";
}
