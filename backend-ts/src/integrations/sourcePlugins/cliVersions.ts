/** 依赖程序版本号：从 CLI 输出里读版本、比较版本、读 npm registry 上的最新版本。 */
const REGISTRY = "https://registry.npmjs.org";

export async function fetchNpmLatest(pkg: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(`${REGISTRY}/${pkg.replace("/", "%2F")}/latest`, {
    headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error(`npm registry HTTP ${response.status}`);
  const body = await response.json() as { version?: unknown };
  return typeof body.version === "string" ? body.version : "";
}

const VERSION_RE = /(?:^|[^\w.])v?(\d{1,3}\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?!\w|\.\d)/;

/** 输出里第一个版本号（去掉前缀 v）；CLI 通常先打印自身版本，"有新版本"之类的提示在后面。 */
export function parseVersion(output: string): string {
  return VERSION_RE.exec(output)?.[1] ?? "";
}

export function normalizeVersion(value: string): string {
  return parseVersion(` ${value.trim()}`);
}

/** 语义化版本比较；预发布版低于同号正式版。 */
export function compareVersions(a: string, b: string): number {
  const [coreA, preA = ""] = a.split("-", 2) as [string, string?];
  const [coreB, preB = ""] = b.split("-", 2) as [string, string?];
  const partsA = coreA.split(".").map(Number);
  const partsB = coreB.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const diff = (partsA[index] ?? 0) - (partsB[index] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  if (preA === preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  return preA.localeCompare(preB, "en", { numeric: true });
}
