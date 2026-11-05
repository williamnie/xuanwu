/**
 * TD-10 第 3 节第 1 步：名片证据的确定性收集（不调模型）。
 *
 * 来源：本机仓库（git remote、README、package.json、部署脚本 / CI 文件名、域名）、该项目的记忆、
 * 导入候选（project_hint 末段等于仓库目录名）、绑定到该项目的会话里出现的人。
 * 每条证据有编号（E1、E2…），模型整理时按编号引用；repo_url 与域名在这里就能确定。
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { RunnerDatabase } from "../../db/database.ts";
import type { Project } from "../../db/repositories/projects.ts";
import type { ProfileEvidenceRef } from "./profileFields.ts";

export type ProfileEvidence = ProfileEvidenceRef & { id: string; text: string };

export type ProfileEvidenceBundle = {
  evidence: ProfileEvidence[];
  repo_url: string;
  /** 仓库文本里出现的域名（已去掉 github、npm 这类通用站点） */
  domains: string[];
  notes: string[];
};

const README_CHARS = 3000;
const FILE_SCAN_CHARS = 20_000;
const IMPORT_CORE_LIMIT = 12;
const IMPORT_HISTORY_LIMIT = 20;
const MEMORY_LIMIT = 30;

const GENERIC_HOSTS = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|npmjs\.(com|org)|shields\.io|localhost|example\.(com|org)|w3\.org|schema\.org|googleapis\.com|gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|vitejs\.dev|reactjs\.org|react\.dev|nodejs\.org|bun\.sh|typescriptlang\.org|mozilla\.org|apple\.com|google\.com|openai\.com|anthropic\.com|claude\.ai|claude\.com|vercel\.com|netlify\.com|docker\.com|expo\.dev|0\.0\.0\.0|127\.0\.0\.1)$/i;

/** 仓库所在目录：本机项目为 cwd；远程节点项目（node://）返回空串。 */
export function localRepoPath(project: Pick<Project, "cwd" | "node_id">): string {
  if (project.node_id || project.cwd.startsWith("node://")) return "";
  return project.cwd;
}

export function repoDirName(project: Pick<Project, "cwd" | "node_path" | "node_id">): string {
  const path = project.node_id ? project.node_path ?? "" : project.cwd;
  return basename(String(path).replace(/\/+$/, ""));
}

export function collectProfileEvidence(db: RunnerDatabase, project: Project): ProfileEvidenceBundle {
  const evidence: ProfileEvidence[] = [];
  const notes: string[] = [];
  const add = (item: Omit<ProfileEvidence, "id">) => {
    evidence.push({ ...item, id: `E${evidence.length + 1}`, text: item.text.slice(0, 3000) });
  };
  let repoUrl = "";
  const domainSources: string[] = [];
  const repo = localRepoPath(project);
  if (!repo) notes.push("仓库在远程节点，本次没有读取仓库内容");
  else if (!existsSync(repo)) notes.push(`本机找不到仓库目录 ${repo}`);
  else {
    repoUrl = gitRemote(repo);
    if (repoUrl) add({ kind: "repo", label: "git remote origin", ref: repo, text: repoUrl });
    const readme = firstExisting(repo, ["README.zh-CN.md", "README.md", "readme.md", "README"]);
    if (readme) {
      const text = readText(join(repo, readme), README_CHARS);
      add({ kind: "repo", label: readme, ref: join(repo, readme), text });
      domainSources.push(readText(join(repo, readme), FILE_SCAN_CHARS));
    }
    const pkg = packageSummary(repo);
    if (pkg) add({ kind: "repo", label: "package.json", ref: join(repo, "package.json"), text: pkg });
    const deployFiles = deployFileNames(repo);
    if (deployFiles.length) {
      add({ kind: "repo", label: "部署 / CI 文件", ref: repo, text: deployFiles.join("\n") });
      for (const file of deployFiles.slice(0, 8)) domainSources.push(readText(join(repo, file), FILE_SCAN_CHARS));
    }
    for (const file of ["package.json", ".env.example", "vercel.json", "netlify.toml", "wrangler.toml"]) {
      if (existsSync(join(repo, file))) domainSources.push(readText(join(repo, file), FILE_SCAN_CHARS));
    }
  }
  const domains = extractDomains(domainSources.join("\n"));
  if (domains.length) add({ kind: "repo", label: "仓库里出现的域名", ref: repo, text: domains.join("\n") });

  for (const memory of projectMemories(db, project)) add(memory);
  for (const candidate of importCandidates(db, project)) add(candidate);
  const people = boundChatPeople(db, project.id);
  if (people.length) add({ kind: "inbox", label: "绑定到本项目的会话里的人", ref: project.id, text: people.join("\n") });
  return { evidence, repo_url: repoUrl, domains, notes };
}

function gitRemote(repo: string): string {
  try {
    const result = spawnSync("git", ["-C", repo, "remote", "get-url", "origin"], { encoding: "utf8", timeout: 5000 });
    return result.status === 0 ? redactUrl(result.stdout.trim()) : "";
  } catch {
    return "";
  }
}

/** https://user:token@host/... 去掉凭据。 */
export function redactUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^@/\s]+@/i, "$1");
}

function firstExisting(dir: string, names: string[]): string {
  return names.find((name) => existsSync(join(dir, name))) ?? "";
}

function readText(path: string, max: number): string {
  try {
    if (statSync(path).size > 2 * 1024 * 1024) return "";
    return readFileSync(path, "utf8").slice(0, max);
  } catch {
    return "";
  }
}

function packageSummary(repo: string): string {
  const raw = readText(join(repo, "package.json"), 200_000);
  if (!raw) return "";
  try {
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    const scripts = pkg.scripts && typeof pkg.scripts === "object" ? pkg.scripts as Record<string, unknown> : {};
    const relevant = Object.entries(scripts).filter(([name]) => /deploy|release|build|dev|start|preview|publish/i.test(name))
      .slice(0, 15).map(([name, command]) => `- ${name}: ${String(command).slice(0, 200)}`);
    return [`name: ${String(pkg.name ?? "")}`, pkg.description ? `description: ${String(pkg.description)}` : "", ...relevant].filter(Boolean).join("\n");
  } catch {
    return "";
  }
}

function deployFileNames(repo: string): string[] {
  const names: string[] = [];
  try {
    for (const entry of readdirSync(repo)) {
      if (/^(deploy|redeploy|release|publish)[\w.-]*\.(sh|ts|js|mjs|py)$/i.test(entry) || /^(Dockerfile|docker-compose\.ya?ml|compose\.ya?ml|vercel\.json|netlify\.toml|wrangler\.toml|fly\.toml|Procfile)$/i.test(entry)) names.push(entry);
    }
    const workflows = join(repo, ".github", "workflows");
    if (existsSync(workflows)) for (const entry of readdirSync(workflows)) if (/\.ya?ml$/i.test(entry)) names.push(`.github/workflows/${entry}`);
  } catch { /* 目录读不了就算没有 */ }
  return names.sort().slice(0, 20);
}

/** 文本里出现的域名（去重，去掉通用站点），最多 15 个。 */
export function extractDomains(text: string): string[] {
  const hosts = new Set<string>();
  for (const match of text.matchAll(/\bhttps?:\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?::\d+)?/gi)) {
    const host = match[1]!.toLowerCase().replace(/\.$/, "");
    if (!GENERIC_HOSTS.test(host)) hosts.add(host);
  }
  return [...hosts].slice(0, 15);
}

function projectMemories(db: RunnerDatabase, project: Project): Omit<ProfileEvidence, "id">[] {
  const name = project.name.trim();
  const dir = repoDirName(project);
  const terms = [...new Set([name, dir].filter((term) => term.length >= 3))];
  const rows = db.sqlite.query<{ id: string; scope: string; content: string; citation_label: string }, string[]>(
    `select id, scope, content, citation_label from pi_memory_items
     where disabled=0 and (expires_at='' or expires_at>?) and ((scope='project' and scope_id=?)${terms.map(() => " or content like ?").join("")})
     order by case when scope='project' then 0 else 1 end, updated_at desc limit ${MEMORY_LIMIT}`
  ).all(new Date().toISOString(), project.id, ...terms.map((term) => `%${term}%`));
  return rows.map((row) => ({
    kind: "memory" as const,
    label: row.scope === "project" ? "项目记忆" : `记忆（${row.citation_label || row.scope}）`,
    ref: row.id,
    text: row.content
  }));
}

function importCandidates(db: RunnerDatabase, project: Project): Omit<ProfileEvidence, "id">[] {
  const dir = repoDirName(project);
  if (!dir) return [];
  const rows = db.sqlite.query<{ id: number; origin: string; section: string; content: string; project_hint: string }, []>(
    "select id, origin, section, content, project_hint from pi_memory_import_candidates where status in ('new','imported') and project_hint<>'' order by id"
  ).all().filter((row) => basename(row.project_hint.replace(/\/+$/, "")) === dir);
  const core = rows.filter((row) => !row.section.startsWith("历史任务")).slice(0, IMPORT_CORE_LIMIT).map((row) => ({
    kind: "import" as const, label: `${row.origin} · ${row.section || "记忆"}`, ref: String(row.id), text: row.content.slice(0, 600)
  }));
  const history = rows.filter((row) => row.section.startsWith("历史任务")).slice(0, IMPORT_HISTORY_LIMIT)
    .map((row) => `- ${row.section.replace(/^历史任务 · /, "")}`);
  return history.length ? [...core, { kind: "import", label: "Codex 在这个仓库做过的事（标题）", ref: dir, text: history.join("\n") }] : core;
}

function boundChatPeople(db: RunnerDatabase, projectId: string): string[] {
  return db.sqlite.query<{ name: string }, [string]>(
    `select distinct coalesce(nullif(p.display_name,''), e.actor) as name from inbox_chats c
     join external_events e on e.inbox_chat_id=c.id and e.is_self=0
     left join inbox_people p on p.source=e.source and p.person_key=e.sender_key
     where c.project_id=? and c.project_binding='user_bound' limit 20`
  ).all(projectId).map((row) => row.name).filter(Boolean);
}
