import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

/**
 * Replay data (events, labels, replay databases, reports) is private: it must never be written
 * inside the repository (ADR-XW-0098 TD-1 §10.1/§10.2). Symlinks are resolved through the nearest
 * existing ancestor, so a link that points into the repository is refused as well.
 */
export class ReplayOutputInsideRepositoryError extends Error {
  constructor(readonly path: string) {
    super(`refusing to write private replay data inside the repository: ${path}`);
    this.name = "ReplayOutputInsideRepositoryError";
  }
}

export function assertOutsideRepository(path: string, repoRoot: string): string {
  const target = resolve(path);
  const root = canonical(resolve(repoRoot));
  for (const candidate of [target, canonical(target)]) {
    if (candidate === root || candidate.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)) {
      throw new ReplayOutputInsideRepositoryError(target);
    }
  }
  return target;
}

/** realpath of the nearest existing ancestor, with the missing tail appended. */
function canonical(path: string): string {
  let existing = path;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return path;
    tail.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ""));
    existing = parent;
  }
  return resolve(realpathSync(existing), ...tail);
}
