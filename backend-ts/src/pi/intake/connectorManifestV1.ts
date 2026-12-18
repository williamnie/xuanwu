// pi-cli-connector.v1：v0 的超集（TD-2 第 4 节）。v0 校验函数原样复用，本文件只加 v1 新字段。
import {
  ENV_RE, addIssue, maxTimeout, optionalBoolean, optionalString, requireID, requireLiteral, requireString,
  safeExecutable, validateAuth, validateCommands, validateEnv, validateHealth, validateTemplate,
  validateTimeout, validateTimeoutValue,
  type CliCommandTemplate, type CliConnectorAuth, type CliConnectorCommand, type CliConnectorEnvVar,
  type CliConnectorHealth, type CliConnectorTimeout, type CliManifestValidationIssue
} from "./cliConnectorManifest.ts";
import { validateSource, type ConnectorSourceSpec } from "./connectorManifestV1Source.ts";
import { isRecord } from "../../util/values.ts";

export type ConnectorSettingType = "text" | "list" | "select" | "multi" | "bool" | "secret";
export type ConnectorSetting = {
  key: string; label: string; type: ConnectorSettingType; description?: string; required?: boolean;
  options?: string[]; default?: string | string[] | boolean; role?: "self_id";
};
/**
 * 依赖程序的新版本检测与升级（2026-11-29）：`npm` 为 npm 包名（最新版本以 npm registry 的 latest 为准）；
 * 升级方式按程序实际安装位置选：npm 全局 → `npm install -g`，Homebrew → `brew upgrade <brew>`，其余用 `self`（程序自带升级命令）。
 * `install` 为一键安装方式（2026-12-17）：`npm` 装 npm 包到 `~/.local`；`script` 为官方安装脚本的 https 地址，`env` 为传给脚本的变量。
 */
export type ConnectorRequirementInstall = { npm: string } | { script: string; env?: Record<string, string> };
export type ConnectorRequirementUpdate = { npm: string; brew?: string; self?: CliCommandTemplate };
export type ConnectorRequirement = { bin: string; check?: CliCommandTemplate; install_doc?: string; install?: ConnectorRequirementInstall; update?: ConnectorRequirementUpdate };
export type ConnectorSetup = { command: CliCommandTemplate; timeout_ms?: number };
export type ConnectorAuthV1 = CliConnectorAuth & { check?: CliCommandTemplate; login?: CliCommandTemplate };
export type ConnectorManifestV1 = {
  manifest_version: "pi-cli-connector.v1"; id: string; name: string; kind: "cli"; version?: string;
  description?: string; auth?: ConnectorAuthV1; env?: CliConnectorEnvVar[]; timeout?: CliConnectorTimeout;
  health?: CliConnectorHealth; commands?: CliConnectorCommand[]; requires?: ConnectorRequirement[];
  setup?: ConnectorSetup | null; settings?: ConnectorSetting[]; source?: ConnectorSourceSpec;
};

export type Issues = CliManifestValidationIssue[];

export const MANIFEST_VERSION_V1 = "pi-cli-connector.v1";
const SETTING_TYPES = new Set<string>(["text", "list", "select", "multi", "bool", "secret"]);
const SETTING_ROLES = new Set<string>(["self_id"]);
const SELF_ID_TYPES = new Set<string>(["text", "list"]);
const OPTION_TYPES = new Set<string>(["select", "multi"]);
// 宿主自己注入的环境变量（TD-2 7.2），插件设置不能占用。
const RESERVED_ENV = new Set(["PATH", "HOME", "LANG", "TZ"]);
const NO_INPUT = new Set<string>();

export function validateConnectorManifestV1(value: unknown): Issues {
  if (!isRecord(value)) return [{ path: "manifest", message: "must be an object" }];
  const issues: Issues = [];
  const maxMs = maxTimeout(value.timeout);
  requireLiteral(issues, value.manifest_version, MANIFEST_VERSION_V1, "manifest_version");
  requireID(issues, value.id, "id");
  requireString(issues, value.name, "name");
  requireLiteral(issues, value.kind, "cli", "kind");
  if (value.version !== undefined) requireString(issues, value.version, "version");
  optionalString(issues, value.description, "description");
  validateAuthV1(issues, value.auth);
  validateEnv(issues, value.env);
  validateTimeout(issues, value.timeout);
  if (value.health !== undefined) validateHealth(issues, value.health, maxMs);
  if (value.commands !== undefined) validateCommands(issues, value.commands, maxMs);
  if (value.commands === undefined && value.source === undefined) {
    addIssue(issues, "manifest", "must declare source or commands");
  }
  validateRequires(issues, value.requires);
  validateSetup(issues, value.setup, maxMs);
  validateSettings(issues, value.settings, envNames(value.env));
  if (value.source !== undefined) validateSource(issues, value.source, maxMs);
  return issues;
}

function validateAuthV1(issues: Issues, value: unknown): void {
  validateAuth(issues, value);
  if (!isRecord(value)) return;
  if (value.check !== undefined) validateTemplate(issues, value.check, "auth.check", NO_INPUT);
  if (value.login !== undefined) validateTemplate(issues, value.login, "auth.login", NO_INPUT);
}

function validateRequires(issues: Issues, value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) return addIssue(issues, "requires", "must be an array");
  value.forEach((item, index) => {
    const path = `requires[${index}]`;
    if (!isRecord(item)) return addIssue(issues, path, "must be an object");
    if (typeof item.bin !== "string" || !safeExecutable(item.bin)) {
      addIssue(issues, `${path}.bin`, "must be a safe executable name or path without shell syntax");
    }
    if (item.check !== undefined) validateTemplate(issues, item.check, `${path}.check`, NO_INPUT);
    optionalString(issues, item.install_doc, `${path}.install_doc`);
    validateRequirementInstall(issues, item.install, `${path}.install`);
    validateRequirementUpdate(issues, item.update, `${path}.update`);
  });
}

const NPM_PACKAGE_RE = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const BREW_FORMULA_RE = /^[a-z0-9][a-z0-9@._+-]*(\/[a-z0-9][a-z0-9@._+-]*){0,2}$/;

const INSTALL_ENV_RE = /^[A-Z][A-Z0-9_]*$/;

function validateRequirementInstall(issues: Issues, value: unknown, path: string): void {
  if (value === undefined) return;
  if (!isRecord(value)) return addIssue(issues, path, "must be an object");
  if ((value.npm === undefined) === (value.script === undefined)) return addIssue(issues, path, "must declare exactly one of npm or script");
  if (value.npm !== undefined && (typeof value.npm !== "string" || !NPM_PACKAGE_RE.test(value.npm))) addIssue(issues, `${path}.npm`, "must be an npm package name");
  if (value.script !== undefined && (typeof value.script !== "string" || !/^https:\/\/[^\s]+$/.test(value.script))) addIssue(issues, `${path}.script`, "must be an https URL");
  if (value.env === undefined) return;
  const valid = isRecord(value.env) && value.script !== undefined
    && Object.entries(value.env).every(([key, item]) => INSTALL_ENV_RE.test(key) && !RESERVED_ENV.has(key) && typeof item === "string");
  if (!valid) addIssue(issues, `${path}.env`, "must map variable names to strings and requires script");
}

function validateRequirementUpdate(issues: Issues, value: unknown, path: string): void {
  if (value === undefined) return;
  if (!isRecord(value)) return addIssue(issues, path, "must be an object");
  if (typeof value.npm !== "string" || !NPM_PACKAGE_RE.test(value.npm)) addIssue(issues, `${path}.npm`, "must be an npm package name");
  if (value.brew !== undefined && (typeof value.brew !== "string" || !BREW_FORMULA_RE.test(value.brew))) {
    addIssue(issues, `${path}.brew`, "must be a Homebrew formula name");
  }
  if (value.self !== undefined) validateTemplate(issues, value.self, `${path}.self`, NO_INPUT);
}

function validateSetup(issues: Issues, value: unknown, maxMs?: number): void {
  if (value === undefined || value === null) return;
  if (!isRecord(value)) return addIssue(issues, "setup", "must be an object or null");
  validateTemplate(issues, value.command, "setup.command", NO_INPUT);
  validateTimeoutValue(issues, value.timeout_ms, "setup.timeout_ms", maxMs);
}

function validateSettings(issues: Issues, value: unknown, declaredEnv: Set<string>): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) return addIssue(issues, "settings", "must be an array");
  const seen = new Set<string>();
  value.forEach((item, index) => {
    const path = `settings[${index}]`;
    if (!isRecord(item)) return addIssue(issues, path, "must be an object");
    validateSettingKey(issues, item.key, `${path}.key`, seen, declaredEnv);
    requireString(issues, item.label, `${path}.label`);
    optionalString(issues, item.description, `${path}.description`);
    optionalBoolean(issues, item.required, `${path}.required`);
    if (typeof item.type !== "string" || !SETTING_TYPES.has(item.type)) {
      return addIssue(issues, `${path}.type`, "must be text, list, select, multi, bool, or secret");
    }
    const options = validateOptions(issues, item, path, item.type);
    validateDefault(issues, item, path, item.type, options);
    validateRole(issues, item, path, item.type);
  });
}

function validateSettingKey(issues: Issues, key: unknown, path: string, seen: Set<string>, declaredEnv: Set<string>): void {
  if (typeof key !== "string" || !ENV_RE.test(key)) {
    return addIssue(issues, path, "must be an uppercase environment variable name");
  }
  if (RESERVED_ENV.has(key) || key.startsWith("XUANWU_")) return addIssue(issues, path, "must not use a host-reserved name");
  if (seen.has(key)) return addIssue(issues, path, "must be unique");
  if (declaredEnv.has(key)) addIssue(issues, path, "must not duplicate an env[] name");
  seen.add(key);
}

function validateOptions(issues: Issues, item: Record<string, unknown>, path: string, type: string): string[] | undefined {
  if (!OPTION_TYPES.has(type)) {
    if (item.options !== undefined) addIssue(issues, `${path}.options`, "only allowed for select or multi");
    return undefined;
  }
  const options = item.options;
  if (!Array.isArray(options) || options.length === 0 || options.some((option) => typeof option !== "string" || option === "")) {
    addIssue(issues, `${path}.options`, "must be a non-empty array of non-empty strings");
    return undefined;
  }
  if (new Set(options).size !== options.length) addIssue(issues, `${path}.options`, "must not contain duplicates");
  return options as string[];
}

function validateDefault(
  issues: Issues, item: Record<string, unknown>, path: string, type: string, options?: string[]
): void {
  if (!("default" in item)) return;
  const value = item.default;
  const at = `${path}.default`;
  if (type === "secret") return addIssue(issues, at, "secret settings must not have a default value");
  if (type === "bool") {
    if (typeof value !== "boolean") addIssue(issues, at, "must be a boolean");
    return;
  }
  if (type === "text") {
    if (typeof value !== "string") addIssue(issues, at, "must be a string");
    return;
  }
  if (type === "select") {
    if (typeof value !== "string") return addIssue(issues, at, "must be a string");
    if (options && !options.includes(value)) addIssue(issues, at, "must be one of options");
    return;
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    return addIssue(issues, at, "must be a string array");
  }
  if (type === "multi" && options && value.some((entry) => !options.includes(entry))) {
    addIssue(issues, at, "must only contain values from options");
  }
}

function validateRole(issues: Issues, item: Record<string, unknown>, path: string, type: string): void {
  if (item.role === undefined) return;
  if (typeof item.role !== "string" || !SETTING_ROLES.has(item.role)) {
    return addIssue(issues, `${path}.role`, "must be self_id");
  }
  if (!SELF_ID_TYPES.has(type)) addIssue(issues, `${path}.role`, "self_id requires type text or list");
}

function envNames(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set();
  return new Set(value.flatMap((item) => isRecord(item) && typeof item.name === "string" ? [item.name] : []));
}
