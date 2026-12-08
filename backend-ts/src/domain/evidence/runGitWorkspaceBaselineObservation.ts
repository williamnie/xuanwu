import { type WorkspaceEntry } from "./runGitWorkspaceBaseline.ts";

export const ISSUE_RUN_GIT_WORKSPACE_BASELINE_CONTRACT = "xw.issue-run-git-workspace-baseline.v1";

export function compareWorkspaceEntry(left: WorkspaceEntry, right: WorkspaceEntry): number {
  return Buffer.from(left.path).compare(Buffer.from(right.path));
}

export function gitObjectID(value: string): boolean {
  return /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(value.trim().toLowerCase());
}

export function normalizedPath(value: string): string {
  const path = requiredText(value, "workspace path").replaceAll("\\", "/");
  if (path.startsWith("/") || path === ".." || path.startsWith("../") || path.includes("/../")) {
    throw new Error("workspace path escapes the repository");
  }
  return path;
}

export function workspaceStatus(value: unknown): string {
  if (typeof value !== "string" || value.length !== 2 || value === "  " ||
    !/^[ MADRCUT?!]{2}$/.test(value)) {
    throw new Error("workspace status must be a two-character Git porcelain status");
  }
  return value;
}

export function canonicalTimestamp(value: unknown): string {
  const text = requiredText(value, "timestamp");
  const date = new Date(text);
  if (!Number.isFinite(date.getTime())) throw new Error("timestamp must be ISO-8601");
  return date.toISOString();
}

export function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} is required`);
  return value.trim();
}
