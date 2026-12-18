/** 玄武支持的最低 herdr 版本：0.9.5。 */
export function herdrVersion(output: string): string {
  return output.match(/\b(\d+)\.(\d+)\.(\d+)\b/)?.[0] ?? "";
}

export function herdrVersionSupported(version: string): boolean {
  const [major, minor, patch] = version.split(".").map(Number);
  if (major === undefined || minor === undefined || patch === undefined) return false;
  return major > 0 || minor > 9 || (minor === 9 && patch >= 5);
}
