import type { ExecutorProvider, ExecutorProviderId } from "../../providers/types.ts";
import { json } from "../errors.ts";
import type { Router } from "../router.ts";
import { bt } from "../../i18n/text.ts";

const DEFAULT_RESTART_DELAY_MS = 250;
const PROVIDER_STOP_TIMEOUT_MS = 2_500;
const SUPERVISOR_ENV_KEYS = ["XPC_SERVICE_NAME", "INVOCATION_ID"] as const;

export type SystemRestartAuditEvent = {
  action: "system.restart";
  actor: "authorized_api";
  at: string;
  decision: "accepted" | "rejected";
  reason: string;
  source: "advanced_runtime";
};

type SystemRestartContext = {
  audit?: (event: SystemRestartAuditEvent) => void;
  providers?: Partial<Record<ExecutorProviderId, ExecutorProvider>>;
  restartDelayMs?: number;
  restartProcess?: () => void;
  supervisorManaged?: boolean;
};

export function registerSystemRestartRoute(router: Router, context: SystemRestartContext): void {
  router.post("/api/system/restart", () => {
    const result = scheduleSystemRestart(context);
    if (!result) {
      recordRestartAudit(context, "rejected", "service is not managed by launchd/systemd");
      return json({ ok: false, message: bt("b.http.system.systemRestartApi.1") }, { status: 501 });
    }
    return json(result, { status: 202 });
  });
}

export function scheduleSystemRestart(context: SystemRestartContext): Record<string, unknown> | null {
  if (!canRestart(context)) return null;
  const delayMs = restartDelayMs(context.restartDelayMs);
  recordRestartAudit(context, "accepted", `restart scheduled after ${delayMs}ms`);
  setTimeout(() => { void stopProvidersThenRestart(context); }, delayMs);
  return {
    ok: true,
    delay_ms: delayMs,
    message: bt("b.http.system.systemRestartApi.2"),
    restart_scheduled: true
  };
}

function canRestart(context: SystemRestartContext): boolean {
  if (context.supervisorManaged !== undefined) return context.supervisorManaged || Boolean(context.restartProcess);
  return Boolean(context.restartProcess) || isSupervisorManaged();
}

function recordRestartAudit(context: SystemRestartContext, decision: SystemRestartAuditEvent["decision"], reason: string): void {
  const event: SystemRestartAuditEvent = {
    action: "system.restart",
    actor: "authorized_api",
    at: new Date().toISOString(),
    decision,
    reason,
    source: "advanced_runtime"
  };
  if (context.audit) context.audit(event);
  else console.info(JSON.stringify({ audit: event }));
}

function isSupervisorManaged(): boolean {
  return SUPERVISOR_ENV_KEYS.some((key) => (Bun.env[key] ?? "").trim() !== "");
}

function restartDelayMs(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : DEFAULT_RESTART_DELAY_MS;
}

async function stopProvidersThenRestart(context: SystemRestartContext): Promise<void> {
  await stopProviders(context.providers);
  (context.restartProcess ?? (() => process.exit(0)))();
}

async function stopProviders(providers: SystemRestartContext["providers"]): Promise<void> {
  await Promise.all(Object.values(providers ?? {}).map(stopProvider));
}

async function stopProvider(provider: ExecutorProvider | undefined): Promise<void> {
  if (!provider?.stop) return;
  try {
    await withTimeout(provider.stop(), PROVIDER_STOP_TIMEOUT_MS);
  } catch (error) {
    console.error(JSON.stringify({
      ok: false,
      service: "xuanwu backend-ts",
      error: error instanceof Error ? error.message : String(error)
    }));
  }
}

async function withTimeout<T>(task: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("provider stop timed out before restart")), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
