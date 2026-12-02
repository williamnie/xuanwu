import { join } from "node:path";

export const DEFAULT_ADDR = "127.0.0.1:3008";
const DEFAULT_STATE_DIR = "data-bun";
const DEFAULT_DB_FILE = "runner.db";
const DEFAULT_AUTH_TOKEN_FILE = "auth_token";

type PathOverrides = {
  stateDir?: string;
  dbPath?: string;
  authTokenFile?: string;
};

type RunnerPaths = {
  stateDir: string;
  dbPath: string;
  authTokenFile: string;
};

export function buildRunnerPaths(overrides: PathOverrides = {}): RunnerPaths {
  const stateDir = cleanPath(overrides.stateDir) ?? DEFAULT_STATE_DIR;
  return {
    stateDir,
    dbPath: cleanPath(overrides.dbPath) ?? join(stateDir, DEFAULT_DB_FILE),
    authTokenFile: cleanPath(overrides.authTokenFile) ?? join(stateDir, DEFAULT_AUTH_TOKEN_FILE)
  };
}

function cleanPath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** 在本机访问玄武用的地址：按服务实际绑定的地址，通配地址换成回环。 */
export function localWebOrigin(addr: string = DEFAULT_ADDR): string {
  const url = new URL(`http://${addr}`);
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  if (url.hostname === "[::]") url.hostname = "[::1]";
  return url.origin;
}
