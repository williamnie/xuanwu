type HookOptions = { home: string; node: string; hub: string; source: string };
export function inspectHooks(options: HookOptions): { agents: string[]; complete: boolean; tokenHash: string };
export function installHooks(options: HookOptions & { token?: string }): void;
