/**
 * v0.4.0 M2.2：不属于任何项目的事（查资料、整理文件、写个小脚本、调研对比……）也能派出去做。
 * 交给内置的「事务」项目：玄武数据目录下的 errands 工作区（git 仓库，便于 Codex 记录改动），
 * 执行权限沿用主人最近一个本机项目的设置，不另开权限。结果照常经验收进 Matter，由主 Pi 交付。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import { getProject, type Project } from "../../db/repositories/projects.ts";
import { createAutomaticallyManagedProject } from "../../domain/project/automaticTakeover.ts";

export const ERRANDS_PROJECT_ID = "errands";

export function ensureErrandsProject(db: RunnerDatabase): Project {
  const existing = getProject(db, ERRANDS_PROJECT_ID);
  if (existing) return existing;
  const cwd = join(dirname(db.path), "errands");
  mkdirSync(cwd, { recursive: true });
  if (!existsSync(join(cwd, ".git"))) spawnSync("git", ["init", "-q"], { cwd, timeout: 10_000 });
  const template = db.sqlite.query<{ provider: string; sandbox: string; approval_policy: string }, []>(
    "select provider, sandbox, approval_policy from projects where cwd not like 'node://%' order by created_at desc limit 1"
  ).get();
  return createAutomaticallyManagedProject(db, {
    id: ERRANDS_PROJECT_ID, name: "事务", cwd,
    ...(template ? { provider: template.provider, sandbox: template.sandbox, approval_policy: template.approval_policy } : {})
  });
}

/** 写给执行者的说明：这不是代码项目，产出要能直接给主人看。 */
export const ERRAND_BRIEF = [
  "这是主人的一件个人事务，不属于任何代码项目。当前目录是玄武的事务工作区，可以在这里放临时文件。",
  "做完后在最后的回复里直接写结果（结论、找到的东西、文件路径），让主人不用再打开任何东西就能看懂。"
].join("\n");
