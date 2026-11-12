/**
 * 钉钉通讯录（personal-agent-experience 10.5）：dws 输出 → 插件 directory 命令的输出行。纯函数，便于单测。
 *
 * dws 的通讯录返回字段没有公开约定（`orgEmployeeModel`、`depts[]` 等是文档里提到的），这里按常见键名
 * 在整棵 JSON 里找，找不到就留空，不猜。
 */
type Json = Record<string, unknown>;

export type DirectoryPerson = {
  user_id: string;
  name: string;
  title: string;
  departments: Array<{ id: string; name: string }>;
  manager_user_id: string;
};

const SAFE = /^[A-Za-z0-9$@][A-Za-z0-9_:+=/.$@-]*$/;

export function safeDirectoryId(value: string): string {
  if (value.length > 256 || !SAFE.test(value)) throw new Error(`invalid id: ${value.slice(0, 40)}`);
  return value;
}

const str = (value: unknown): string =>
  typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";

/** 在 JSON 树里按键名找第一个非空字符串（广度优先，最多 5 层）。 */
export function findString(root: unknown, keys: string[]): string {
  const wanted = new Set(keys.map((key) => key.toLowerCase()));
  let level: unknown[] = [root];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next: unknown[] = [];
    for (const node of level) {
      if (Array.isArray(node)) { next.push(...node); continue; }
      if (!node || typeof node !== "object") continue;
      for (const [key, value] of Object.entries(node as Json)) {
        if (wanted.has(key.toLowerCase()) && str(value) !== "") return str(value);
        if (value && typeof value === "object") next.push(value);
      }
    }
    level = next;
  }
  return "";
}

/** dws 结果里的人：常见是 `{result: [...]}`、`{data: {list: [...]}}` 或直接一个对象。 */
export function personNodes(output: unknown): Json[] {
  const root = output && typeof output === "object" ? output as Json : {};
  for (const candidate of [root.result, root.data, (root.data as Json | undefined)?.list, (root.data as Json | undefined)?.users, root.users, root.list]) {
    if (Array.isArray(candidate)) return candidate.filter((item): item is Json => Boolean(item) && typeof item === "object");
  }
  return Object.keys(root).length ? [root] : [];
}

export function directoryPerson(node: unknown): DirectoryPerson {
  return {
    user_id: findString(node, ["userId", "user_id", "userid", "staffId"]),
    name: findString(node, ["orgUserName", "name", "nick", "userName"]),
    title: findString(node, ["orgTitle"]) || positionTitle(node) || findString(node, ["title", "position", "jobTitle", "job_title"]),
    departments: departments(node),
    manager_user_id: findString(node, ["orgMasterUserId"]) || findString(node, ["managerUserId", "manager_userid", "managerUserid", "leaderUserId", "supervisorUserId"]),
  };
}

/** positions 可为字符串或带名字的对象数组；跳过空项及只有 ID 的项。 */
function positionTitle(root: unknown): string {
  let level: unknown[] = [root];
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next: unknown[] = [];
    for (const node of level) {
      if (Array.isArray(node)) { next.push(...node); continue; }
      if (!node || typeof node !== "object") continue;
      for (const [key, value] of Object.entries(node as Json)) {
        if (key === "positions" && Array.isArray(value)) {
          for (const item of value) {
            const name = typeof item === "string" ? item.trim()
              : item && typeof item === "object"
                ? ["name", "positionName", "title", "position"].map((key) => (item as Json)[key])
                  .find((value) => typeof value === "string" && value.trim()) : "";
            if (typeof name === "string" && name.trim()) return name.trim();
          }
        } else if (value && typeof value === "object") next.push(value);
      }
    }
    level = next;
  }
  return "";
}

function departments(node: unknown): DirectoryPerson["departments"] {
  const found: DirectoryPerson["departments"] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach((item) => visit(item, depth + 1)); return; }
    const record = value as Json;
    const id = str(record.deptId ?? record.dept_id ?? record.departmentId);
    const name = str(record.deptName ?? record.dept_name ?? record.departmentName);
    if (id !== "" || name !== "") { found.push({ id, name }); return; }
    for (const [key, child] of Object.entries(record)) {
      if (/dept|department/i.test(key) && Array.isArray(child) && child.every((item) => typeof item === "number" || typeof item === "string")) {
        child.forEach((item) => found.push({ id: str(item), name: "" }));
      } else visit(child, depth + 1);
    }
  };
  visit(node, 0);
  const seen = new Set<string>();
  return found.filter((item) => { const key = `${item.id}|${item.name}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 8);
}

export const userIdArgs = (openDingtalkId: string): string[] =>
  ["contact", "user", "get-by-open-dingtalk-id", `--id=${safeDirectoryId(openDingtalkId)}`, "--format", "json"];
export const userDetailArgs = (userIds: string[]): string[] =>
  ["contact", "user", "get", `--ids=${userIds.map(safeDirectoryId).join(",")}`, "--format", "json"];
export const selfArgs = (): string[] => ["contact", "user", "get-self", "--format", "json"];
