import { Value } from "typebox/value";
import type { RunnerDatabase } from "../../db/database.ts";
import { createSkillLibraryTools, experienceTemplateSchema } from "../../pi/tools/skillLibraryTools.ts";
import { Type } from "typebox";
import { selectExperienceTemplate } from "../../skills/experienceTemplates.ts";
import { libraryProject, listSkillLibrary, publicManagedSkill, requireManagedSkill, verifyLibrarySkill } from "../../skills/libraryService.ts";
import { validateManagedSkill } from "../../skills/managedStore.ts";
import { dirname } from "node:path";
import { SkillLibraryError } from "../../skills/managedTypes.ts";
import { HttpError, json, parseJsonBody } from "../errors.ts";
import type { Router } from "../router.ts";
import { importLocalSkill, listLocalSkillImportCandidates } from "../../skills/localImport.ts";
import { IMPORT_AGENTS } from "../../skills/managedSource.ts";
import { isLocalRequest } from "../pi/piLocalPiImportApi.ts";
import { bt } from "../../i18n/text.ts";

export type SkillLibraryRouteOptions = { localHomeDir?: string };

const localImportSchema = Type.Object({
  agent: Type.Union(IMPORT_AGENTS.map(item => Type.Literal(item))),
  name: Type.String({ minLength: 1, maxLength: 512, pattern: "^(?!/)(?!.*\\\\)(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*//).+$" }),
  project_id: Type.Optional(Type.String({ minLength: 1 })),
  scope: Type.Optional(Type.Union([Type.Literal("instance"), Type.Literal("project")])),
  enabled: Type.Optional(Type.Boolean())
}, { additionalProperties: false });

export function registerSkillLibraryRoutes(router: Router, db: RunnerDatabase, options: SkillLibraryRouteOptions = {}): void {
  router.get("/api/pi/skill-library", request => response(() => listSkillLibrary(db, new URL(request.url).searchParams.get("project_id") || undefined)));
  // 与记忆导入一致，沿用 HTTP 登录鉴权，目录始终属于玄武服务器。
  router.get("/api/pi/skill-library/local-import", request => response(async () => ({
    ...await listLocalSkillImportCandidates(db, { project_id: new URL(request.url).searchParams.get("project_id") || undefined }, { home: options.localHomeDir }),
    server_local: isLocalRequest(request)
  })));
  router.post("/api/pi/skill-library/local-import", async request => {
    const body = await parseJsonBody(request);
    if (!Value.Check(localImportSchema, body)) throw new HttpError(400, bt("b.http.settings.skillLibraryApi.1"));
    return response(async () => ({ ...await importLocalSkill(db, body, { home: options.localHomeDir }), server_local: isLocalRequest(request) }));
  });
  router.get("/api/pi/skill-library/:key", request => response(async () => {
    const key = new URL(request.url).pathname.split("/").at(-1)!;
    const skill = requireManagedSkill(db, key);
    const validated = await validateManagedSkill(dirname(db.path), skill);
    return { skill: publicManagedSkill(skill), instructions: validated.metadata.instructions, verification: await verifyLibrarySkill(db, key) };
  }));
  const action = (toolName: string) => (request: Request) => response(async () => {
      const body = await parseJsonBody(request);
      const project = libraryProject(db, body && typeof body === "object" && "project_id" in body && typeof body.project_id === "string" ? body.project_id : undefined);
      const definition = createSkillLibraryTools(db, project, { source: "runner_chat" }).find(item => item.name === toolName)!;
      if (!Value.Check(definition.parameters, body)) throw new HttpError(400, bt("b.http.settings.skillLibraryApi.2"));
      return (await definition.execute(`web:${crypto.randomUUID()}`, body as never, undefined, undefined, undefined as never)).details;
    });
  router.post("/api/pi/skill-library/inspect", action("skill_inspect_source"));
  router.post("/api/pi/skill-library/install", action("skill_install"));
  router.post("/api/pi/skill-library/manage", action("skill_manage"));
  router.post("/api/pi/skill-library/verify", action("skill_verify"));
  router.post("/api/pi/skill-library/templates/draft", action("skill_template_draft"));
  router.post("/api/pi/skill-library/templates/select", request => response(async () => {
    const body = await parseJsonBody(request);
    const schema = Type.Object({ ...experienceTemplateSchema.properties,
      template_revision: Type.String({ pattern: "^[a-f0-9]{64}$" }),
      choice: Type.Union([Type.Literal("save"), Type.Literal("save_and_enable"), Type.Literal("enable"), Type.Literal("rollback")]),
      key: Type.Optional(Type.String({ minLength: 1 })), expected_revision: Type.Optional(Type.String({ minLength: 1 })),
      revision: Type.Optional(Type.String({ minLength: 1 }))
    }, { additionalProperties: false });
    if (!Value.Check(schema, body)) throw new HttpError(400, bt("b.http.settings.skillLibraryApi.3"));
    libraryProject(db, body.project_id);
    return selectExperienceTemplate(db, body);
  }));
}

async function response(action: () => unknown): Promise<Response> {
  try { return json(await action()); }
  catch (error) {
    if (error instanceof SkillLibraryError) throw new HttpError(error.status, error.message);
    throw error;
  }
}
