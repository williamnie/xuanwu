import { bt } from "../i18n/text.ts";
export type SkillScope = "instance" | "project";
export type SkillSource = {
  kind: "local" | "git" | "inline";
  location?: string;
  ref?: string;
  subdirectory?: string;
  content?: string;
  /** 仅 inline：SKILL.md 以外的文字文件（相对路径 → 内容），由本机导入流程生成（TD-8 B3）。 */
  files?: Record<string, string>;
  /** 仅 inline：从本机 agent 目录导入时的来源，用于标"已导入""有更新"。 */
  origin?: SkillImportOrigin;
};
export type SkillImportOrigin = { agent: string; path: string; digest: string };
export type SkillRevision = {
  revision: string;
  directory: string;
  digest: string;
  source: SkillSource;
  resolved_ref?: string;
  installed_at: string;
};
export type ManagedSkill = {
  key: string;
  id: string;
  scope: SkillScope;
  project_id: string;
  enabled: boolean;
  revision: string;
  revisions: SkillRevision[];
  cleanup_pending?: boolean;
};
export type SkillCatalog = { version: 1; generation: number; skills: ManagedSkill[] };
export class SkillLibraryError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "SkillLibraryError"; }
}
export function skillID(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 64) {
    throw new SkillLibraryError(400, bt("b.skills.managedTypes.1"));
  }
  return value;
}
