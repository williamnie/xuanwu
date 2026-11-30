import { redactSensitiveText } from "./redact.ts";

export function safeError(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error));
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function truncateRunes(value: string, maxRunes: number): string {
  const runes = [...value];
  if (runes.length <= maxRunes) return value;
  if (maxRunes <= 1) return "…";
  return `${runes.slice(0, maxRunes - 1).join("")}…`;
}

export function safeText(value: unknown): string {
  return typeof value === "string" ? redactSensitiveText(value).trim() : "";
}

export function boundedText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

export function singleLine(value: string): string {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).join(" / ");
}

export function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}
