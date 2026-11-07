import { formatJSON } from "./output.ts";
import { parseFlags, enabled } from "./maintenance.arguments.ts";
import { COMMANDS } from "./maintenance.commands.ts";
import type { Report } from "./maintenance.model.ts";

function parseCommand(args: string[]) {
  const family = args[0]?.trim();
  const command = args[1]?.trim();
  if (!family || !command) throw new Error("usage: maintenance <events|db|attention> <command> [flags]");
  const flags = parseFlags(args.slice(2));
  const definition = COMMANDS[`${family} ${command}`];
  if (!definition) throw new Error(`unknown maintenance command: ${family} ${command}`);
  const allowed = new Set([...definition.flags, "json"]);
  const unknown = Object.keys(flags).find((name) => !allowed.has(name));
  if (unknown) throw new Error(`Unknown argument: --${unknown}`);
  return { definition, flags };
}

export function runMaintenance(args: string[]): string {
  const { definition, flags } = parseCommand(args);
  if (!("run" in definition)) throw new Error("events prune requires runMaintenanceAsync");
  const report = definition.run(flags);
  return enabled(flags, "json") ? formatJSON(report) : humanSummary(report, flags.report);
}

export async function runMaintenanceAsync(args: string[]): Promise<string> {
  const { definition, flags } = parseCommand(args);
  const report = "asyncRun" in definition ? await definition.asyncRun(flags) : definition.run(flags);
  return enabled(flags, "json") ? formatJSON(report) : humanSummary(report, flags.report);
}

export function humanSummary(report: Report, reportPath: string | undefined): string {
  if (report.operation === "events_prune") {
    const rules = report.rules as Array<{ rule: string; matched_rows: number; bytes: number; modified_rows: number }>;
    return `events_prune dry_run=${Boolean(report.dry_run)}\n` + rules.map((r) =>
      `${r.rule} matched_rows=${r.matched_rows} bytes=${r.bytes} modified_rows=${r.modified_rows}\n`).join("") + `artifacts=${JSON.stringify(report.artifacts)}\n${report.hint}\n`;
  }
  const operation = String(report.operation ?? "maintenance");
  return `${operation} dry_run=${Boolean(report.dry_run)} paused=${Boolean(report.paused)}${reportPath ? ` report=${reportPath}` : ""}\n`;
}
