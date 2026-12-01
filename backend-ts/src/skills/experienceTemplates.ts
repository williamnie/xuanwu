import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { RunnerDatabase } from "../db/database.ts";
import { getPiMemoryItem } from "../db/repositories/pi/memoryItems.ts";
import { listPiMemoryHistory } from "../db/repositories/pi/memoryHistory.ts";
import { parseMemoryExperience, type MemoryExperience } from "../pi/memory/memoryExperience.ts";
import { memoryEvidenceRejection } from "../pi/memory/memoryEvidence.ts";
import { containsSensitiveMemoryContent, transientStatusSnapshot } from "../pi/memory/memoryPolicy.ts";
import { executeSafePiAction, type PiActionContext } from "../pi/actions/actionEngine.ts";
import { scopedRunnerChatActionContext } from "../pi/runnerTools/runnerChatAuthorization.ts";
import { changeManagedSkill, currentSkillRevision, installManagedSkill } from "./managedStore.ts";
import { publicManagedSkill, requireManagedSkill, verifyLibrarySkill } from "./libraryService.ts";
import { EXPERIENCE_TEMPLATE_MARKER } from "./experienceTemplateFormat.ts";
import { SkillLibraryError, skillID, type ManagedSkill } from "./managedTypes.ts";
import { bt } from "../i18n/text.ts";

type ExperienceTemplateInput = {
  id: string; project_id: string; memory_id: string; expected_memory_revision: number;
};
type ExperienceTemplateChoice = ExperienceTemplateInput & {
  template_revision: string; choice: "save" | "save_and_enable" | "enable" | "rollback";
  key?: string; expected_revision?: string; revision?: string;
};

// Pi 选择值得提炼的经验；Host 只核实稳定版本、独立验证、归属和安全边界。
// 历史 sourceRevision 只从已保存的目标版本读取，仍必须核验当前经验修订及适用范围。
export function createExperienceTemplateDraft(db: RunnerDatabase, input: ExperienceTemplateInput, sourceRevision = input.expected_memory_revision) {
  skillID(input.id);
  const memory = getPiMemoryItem(db, input.memory_id);
  if (!memory || memory.scope !== "project" || memory.scope_id !== input.project_id) throw new SkillLibraryError(403, bt("b.skills.experienceTemplates.1"));
  if (memory.disabled) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.2"));
  if (memory.revision !== input.expected_memory_revision) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.3"));
  if (memory.authority !== "evidence_backed" || !["resolution", "debugging_pattern"].includes(memory.kind) || memory.confidence === "low") {
    throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.4"));
  }
  let current = parseMemoryExperience(memory.content);
  if (!current || current.outcome === "diagnosis_only") throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.5"));
  assertSafeExperience(current);
  const rejection = memoryEvidenceRejection(db, input.project_id, current);
  if (rejection) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.6", { rejection }));
  const history = listPiMemoryHistory(db, memory.id);
  if (sourceRevision !== memory.revision) {
    const source = history.find(entry => entry.revision === sourceRevision)?.snapshot;
    const experience = parseMemoryExperience(source?.content || "");
    if (!experience || sourceRevision > memory.revision || source?.disabled || source?.authority !== "evidence_backed" ||
      source?.scope !== memory.scope || source?.scope_id !== memory.scope_id || source?.kind !== memory.kind ||
      stableKnowledge(experience) !== stableKnowledge(current) || history.some(entry => entry.revision > sourceRevision &&
        ["correct", "edit", "disable", "enable", "forget"].includes(entry.operation))) {
      throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.7"));
    }
    assertSafeExperience(experience);
    const reason = memoryEvidenceRejection(db, input.project_id, experience);
    if (reason) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.8", { reason }));
    current = experience;
  }
  const knowledge = stableKnowledge(current);
  const validations: Array<{ memory_revision: number; work_id: string; run_id: string; refs: string[]; evidence_refs: string[]; method: string; version: string }> = [];
  const works = new Set<string>();
  // 修正、停用或人工编辑后，旧范围的成功不能继续充当新范围的验证。
  for (const entry of history.filter(entry => entry.revision <= sourceRevision).reverse().slice(0, 128)) {
    const item = entry.snapshot;
    const experience = parseMemoryExperience(item.content || "");
    if (!experience || item.disabled || item.authority !== "evidence_backed" || item.kind !== memory.kind ||
      item.scope !== "project" || item.scope_id !== input.project_id || stableKnowledge(experience) !== knowledge) break;
    assertSafeExperience(experience);
    if (!works.has(experience.source.work_id) && !memoryEvidenceRejection(db, input.project_id, experience)) {
      works.add(experience.source.work_id);
      validations.push({ memory_revision: entry.revision, ...experience.source,
        evidence_refs: experience.verification.evidence_refs, method: experience.verification.method, version: experience.version });
    }
    if (["correct", "edit", "disable", "enable"].includes(entry.operation)) break;
  }
  if (validations.length < 2) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.9"));
  validations.reverse();
  const provenance = { schema_version: 1 as const, project_id: input.project_id, memory_id: memory.id,
    memory_revision: sourceRevision, validations };
  if (containsSensitiveMemoryContent(JSON.stringify(provenance))) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.10"));
  const content = [
    "---", `name: ${input.id}`, `description: ${JSON.stringify(`经过多次验证的项目经验模板：${current.applies_when}`)}`,
    `${EXPERIENCE_TEMPLATE_MARKER} ${JSON.stringify(provenance)}`, "---", "",
    "## 输入要求", "- 读取新任务的目标、当前项目、代码或环境版本、输入材料、验收要求和交付目标。",
    "- 从当前任务重新取得工具授权；缺少必要输入或权限时停止对应步骤并说明缺口。", "",
    "## 适用条件", current.applies_when, `已验证环境：${current.version}`, "",
    "## 步骤", "1. 根据新任务输入复现症状，核对适用条件和环境版本。", `2. 检查根因：${current.root_cause}`,
    `3. 在新任务授权范围内应用处理方式：${current.resolution}`, "4. 执行下列验证，记录本次实际结果与未验证边界。", "",
    "## 验证方式", current.verification.method,
    "重新生成新任务的 Evidence；历史验证仅说明来源，不代表新任务已通过。", "",
    "## 交付目标", "交付新任务所要求的修改或产物，以及实际验证命令、结果、来源版本和剩余限制。",
    "需要代码、脚本或依赖变更时交给现有 Coding Provider 的 Work → Run → Evidence → Handoff 路径。", "",
    "## 范围与授权", `仅适用于项目 ${JSON.stringify(input.project_id)}。`,
    "模板只提供说明，不增加工具、委派或外部操作权限。安装目录不可变，输出放在新任务工作区。",
    "来源元数据仅用于追溯；不要恢复历史任务状态、沿用历史授权或操作来源 Work/Run。", ""
  ].join("\n");
  if (Buffer.byteLength(content) > 128 * 1024) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.11"));
  return { schema_version: 1 as const, status: "draft" as const, enabled: false as const, scope: "project" as const,
    ...input, template_revision: createHash("sha256").update(content).digest("hex"), provenance, content,
    selection: { endpoint: "/api/pi/skill-library/templates/select", choices: ["save", "save_and_enable"] } };
}

// 仅由用户的 HTTP 选择入口调用；不注册成可由模型自行调用的写工具。
export async function selectExperienceTemplate(db: RunnerDatabase, input: ExperienceTemplateChoice, context: PiActionContext = { source: "runner_chat" }) {
  if (!["save", "save_and_enable", "enable", "rollback"].includes(input.choice)) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.12"));
  if (Boolean(input.key) !== Boolean(input.expected_revision)) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.13"));
  const existingChoice = input.choice === "enable" || input.choice === "rollback";
  if (existingChoice && !input.key) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.14"));
  if ((input.choice === "rollback") !== Boolean(input.revision)) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.15"));
  if (input.key && input.choice === "save_and_enable") throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.16"));
  let selected: { content: string; memoryRevision: number } | undefined;
  if (input.key) {
    const installed = requireManagedSkill(db, input.key);
    if (installed.id !== input.id || installed.scope !== "project" || installed.project_id !== input.project_id) throw new SkillLibraryError(403, bt("b.skills.experienceTemplates.17"));
    if (installed.revision !== input.expected_revision) throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.18"));
    if (existingChoice) selected = selectedTemplate(installed, input);
  }
  const draft = createExperienceTemplateDraft(db, input, selected?.memoryRevision);
  if (draft.template_revision !== input.template_revision || (selected && selected.content !== draft.content)) {
    throw new SkillLibraryError(409, bt("b.skills.experienceTemplates.19"));
  }
  const operation = existingChoice ? input.choice as "enable" | "rollback" : input.key ? "update" : undefined;
  const actionType = operation ? `skill.${operation}` : "skill.install";
  return executeSafePiAction(db, scopedRunnerChatActionContext(context, actionType, { projectID: input.project_id }), {
    actionType, projectID: input.project_id,
    payload: { id: input.id, project_id: input.project_id, memory_id: input.memory_id,
      expected_memory_revision: input.expected_memory_revision, template_revision: draft.template_revision,
      choice: input.choice, ...(input.key ? { key: input.key, expected_revision: input.expected_revision } : {}),
      ...(input.revision ? { revision: input.revision } : {}) },
    execute: async () => {
      const source = { kind: "inline" as const, content: draft.content };
      const selection = { experienceTemplateSelection: true };
      const skill = operation
        ? await changeManagedSkill(dirname(db.path), { key: input.key!, expected_revision: input.expected_revision!, operation,
          ...(operation === "update" ? { source } : {}), ...(input.revision ? { revision: input.revision } : {}) }, selection)
        : await installManagedSkill(dirname(db.path), { id: input.id, scope: "project", project_id: input.project_id, source, enabled: input.choice === "save_and_enable" }, selection);
      return { skill: publicManagedSkill(skill), template_revision: draft.template_revision, provenance: draft.provenance, verification: await verifyLibrarySkill(db, skill.key) };
    }
  });
}

function selectedTemplate(skill: ManagedSkill, input: ExperienceTemplateChoice) {
  const revision = input.choice === "rollback" ? skill.revisions.find(item => item.revision === input.revision) : currentSkillRevision(skill);
  const content = revision?.source.kind === "inline" ? revision.source.content : undefined;
  let provenance;
  try { provenance = JSON.parse(content?.match(/^xuanwu-experience-template: (.+)$/m)?.[1] || ""); }
  catch { throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.20")); }
  if (!provenance || provenance.schema_version !== 1 || provenance.memory_id !== input.memory_id || provenance.project_id !== input.project_id ||
    !Number.isSafeInteger(provenance.memory_revision) || provenance.memory_revision < 1) throw new SkillLibraryError(403, bt("b.skills.experienceTemplates.21"));
  return { content: content!, memoryRevision: provenance.memory_revision as number };
}

function stableKnowledge(experience: MemoryExperience): string {
  return JSON.stringify([experience.outcome || "verified_resolution", experience.applies_when, experience.symptom,
    experience.root_cause, experience.resolution, experience.failed_attempts, experience.version]);
}

function assertSafeExperience(experience: MemoryExperience): void {
  if (containsSensitiveMemoryContent(JSON.stringify(experience))) throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.22"));
  const { source: _source, verification, ...knowledge } = experience;
  const reusableText = JSON.stringify({ ...knowledge, verification: verification.method });
  if (transientStatusSnapshot(reusableText) || /xw:(?:work|run|evidence|handoff):|(?:issue|work|run|任务)\s*#?\d+/i.test(reusableText)) {
    throw new SkillLibraryError(400, bt("b.skills.experienceTemplates.23"));
  }
}
