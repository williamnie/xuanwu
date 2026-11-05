/**
 * TD-10 第 4 节：导入候选里出现过、但还没加入玄武的仓库（按仓库目录名比对）。只读建议，由用户决定是否添加。
 */
import { basename } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { listProjects } from "../../db/repositories/projects.ts";
import { repoDirName } from "./profileEvidence.ts";

export type DiscoveredRepo = { name: string; path: string; candidates: number };

export function listDiscoveredRepos(db: RunnerDatabase): DiscoveredRepo[] {
  const known = new Set(listProjects(db).map((project) => repoDirName(project).toLowerCase()).filter(Boolean));
  const rows = db.sqlite.query<{ project_hint: string; n: number }, []>(
    "select project_hint, count(*) as n from pi_memory_import_candidates where project_hint<>'' and status<>'blocked' group by project_hint"
  ).all();
  const byName = new Map<string, DiscoveredRepo>();
  for (const row of rows) {
    const path = row.project_hint.replace(/\/+$/, "");
    const name = basename(path);
    // Codex 的临时 worktree 和按日期建的草稿目录不算仓库。
    if (!name || known.has(name.toLowerCase()) || /\/\.codex\/worktrees\/|\/Documents\/Codex\/\d{4}-\d{2}-\d{2}\//.test(path)) continue;
    const current = byName.get(name);
    if (current) current.candidates += Number(row.n);
    else byName.set(name, { name, path, candidates: Number(row.n) });
  }
  return [...byName.values()].sort((a, b) => b.candidates - a.candidates || a.name.localeCompare(b.name));
}
