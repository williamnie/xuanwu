import { SkillLibraryError } from "./managedTypes.ts";
import { bt } from "../i18n/text.ts";

export const EXPERIENCE_TEMPLATE_MARKER = "xuanwu-experience-template:";
export type ExperienceTemplateSelection = { experienceTemplateSelection?: boolean };

export function isExperienceTemplate(content: string): boolean {
  return content.includes(EXPERIENCE_TEMPLATE_MARKER);
}

export function assertExperienceTemplateSelection(options: ExperienceTemplateSelection): void {
  if (options.experienceTemplateSelection !== true) {
    throw new SkillLibraryError(403, bt("b.skills.experienceTemplateFormat.1"));
  }
}

export function assertExperienceTemplateScope(content: string, scope: string, projectID: string): void {
  if (!isExperienceTemplate(content)) return;
  let provenance;
  try { provenance = JSON.parse(content.match(/^xuanwu-experience-template: (.+)$/m)?.[1] || ""); }
  catch { throw new SkillLibraryError(400, bt("b.skills.experienceTemplateFormat.2")); }
  if (!provenance || provenance.schema_version !== 1 || scope !== "project" || provenance.project_id !== projectID) {
    throw new SkillLibraryError(403, bt("b.skills.experienceTemplateFormat.3"));
  }
}
