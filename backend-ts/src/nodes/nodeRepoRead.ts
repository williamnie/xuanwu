import { readRepoExcerpt, readRepoTree, searchRepo } from "../pi/tools/repoReadActions.ts";
import type { NodeCommandHandler } from "./agent.model.ts";
import { searchProjectReferences } from "../http/projects/projectReferences.ts";

/** PI 验收对远程项目的只读仓库访问：节点上复用中心同一套有界扫描、路径越界与敏感文件规则。 */
export type NodeRepoReadMethod = "excerpt" | "search" | "tree" | "references";
export type NodeRepoReadParams = { input: Record<string, unknown>; method: NodeRepoReadMethod; path: string };

const METHODS = new Set<NodeRepoReadMethod>(["excerpt", "search", "tree", "references"]);

export const nodeRepoReadHandlers: Record<string, NodeCommandHandler> = {
  "repo.read": async (params, agent) => {
    const value = params as Partial<NodeRepoReadParams> | null;
    if (typeof value?.path !== "string" || !METHODS.has(value.method as NodeRepoReadMethod)) {
      throw new Error("invalid repo.read params");
    }
    const input = value.input && typeof value.input === "object" && !Array.isArray(value.input) ? value.input : {};
    const project = { cwd: await agent.resolveAllowedPath(value.path) };
    if (value.method === "references") return searchProjectReferences(project.cwd, {
      limit: typeof input.limit === "number" ? input.limit : undefined,
      query: typeof input.query === "string" ? input.query : undefined,
      type: typeof input.type === "string" ? input.type : undefined
    }, true);
    if (value.method === "excerpt") return readRepoExcerpt(project, input as never);
    if (value.method === "search") return searchRepo(project, input as never);
    return readRepoTree(project, input as never);
  }
};
