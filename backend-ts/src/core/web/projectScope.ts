/** 兼容已收藏的工作空间链接，只在第一次进入时给全局页设置筛选。 */
export function oldProjectRoute(where: string): { path: string; filter?: number } | undefined {
  if (where === "projects") return { path: "settings/projects" };
  const hit = /^projects\/([1-9]\d*)(?:\/(overview|profile|settings|board|sessions))?$/.exec(where);
  if (!hit || !Number.isSafeInteger(Number(hit[1]))) return;
  if (hit[2] === "board" || hit[2] === "sessions") return { path: hit[2] === "board" ? "issues" : "remote", filter: Number(hit[1]) };
  return { path: "settings/projects/" + hit[1] };
}

/** 仓库地址是去凭据的 host/path，环境说明可能是 Markdown 或普通文字。 */
export function projectLinks(remote: string | null, envs = "") {
  const links = new Map<string, { href: string; label: string }>();
  function add(raw: string, label: string) {
    try {
      const url = new URL(raw);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || links.has(url.href)) return;
      links.set(url.href, { href: url.href, label: label || url.host });
    } catch { /* 无效地址留在原文里。 */ }
  }
  if (remote && !remote.includes("://") && remote.includes("/")) add("https://" + remote, "");
  for (const line of envs.split("\n")) {
    for (const hit of line.matchAll(/https?:\/\/[^\s<>"'\])，。；、]+/giu)) {
      const label = line.slice(0, hit.index).replace(/^[\s*#\[\-]+|[\s\](:：]+$/gu, "");
      add(hit[0], label.length <= 32 && !label.includes("://") ? label : "");
    }
  }
  return [...links.values()];
}
