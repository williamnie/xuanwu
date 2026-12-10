const RUSAGE_INFO_V4 = 4;
// macOS <sys/resource.h> 中 sizeof(struct rusage_info_v4) = 296 字节。
// 此前写死 256 字节会导致 proc_pid_rusage 内核越界踩写后 40 字节，破坏相邻 JSC 堆对象并在 GC 线程触发 SIGSEGV。
// 预留 512 字节并复用静态缓冲区，避免越界与高频小 buffer 分配。
export const RUSAGE_INFO_V4_BYTES = 512;
const RESIDENT_SIZE_OFFSET = 64;
const PHYS_FOOTPRINT_OFFSET = 72;
const rusageBuffer = new Uint8Array(RUSAGE_INFO_V4_BYTES);
const rusageView = new DataView(rusageBuffer.buffer);

type ProcPidRusage = (pid: number, flavor: number, buffer: unknown) => number;
type DarwinRusageBinding = {
  handle: unknown;
  procPidRusage: ProcPidRusage;
  pointer: (buffer: Uint8Array) => unknown;
};

let bindingPromise: Promise<DarwinRusageBinding | undefined> | undefined;
let loadedBinding: DarwinRusageBinding | undefined;

/** Current resident bytes of `pid`; `null` when the process no longer exists, `undefined` when unknown. */
export type ProcessResidentProbe = (pid: number) => number | null | undefined;

/**
 * Synchronous, non-suspending resident-size read for the memory observer's
 * cached process rows. Uses the rusage binding once the footprint probe has
 * loaded it; before that (and off macOS) it only answers whether the PID is
 * still alive, so callers keep their cached size for live processes and drop
 * rows whose process has exited.
 */
export const readProcessResidentBytes: ProcessResidentProbe = (pid) => {
  if (!positivePID(pid)) return null;
  const binding = loadedBinding;
  if (binding) {
    rusageBuffer.fill(0);
    if (binding.procPidRusage(pid, RUSAGE_INFO_V4, binding.pointer(rusageBuffer)) === 0) {
      const bytes = Number(rusageView.getBigUint64(RESIDENT_SIZE_OFFSET, true));
      if (Number.isSafeInteger(bytes) && bytes >= 0) return bytes;
    }
  }
  return processExists(pid) ? undefined : null;
};

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/**
 * Reads macOS `phys_footprint` without spawning `/usr/bin/footprint`.
 *
 * `footprint` suspends inspected processes and must not be launched by Core
 * against itself. `proc_pid_rusage(RUSAGE_INFO_V4)` is a non-suspending kernel
 * query and works for Core plus its same-user provider descendants.
 */
export async function collectDarwinPhysicalFootprints(pids: number[]): Promise<Map<number, number>> {
  if (process.platform !== "darwin") return new Map();
  const binding = await darwinRusageBinding();
  if (!binding) return new Map();
  const values = new Map<number, number>();
  for (const pid of new Set(pids.filter(positivePID))) {
    rusageBuffer.fill(0);
    const result = binding.procPidRusage(pid, RUSAGE_INFO_V4, binding.pointer(rusageBuffer));
    if (result !== 0) continue;
    const bytes = Number(rusageView.getBigUint64(PHYS_FOOTPRINT_OFFSET, true));
    if (Number.isSafeInteger(bytes) && bytes > 0) values.set(pid, bytes);
  }
  return values;
}

async function darwinRusageBinding(): Promise<DarwinRusageBinding | undefined> {
  bindingPromise ??= loadDarwinRusageBinding().then((binding) => (loadedBinding = binding));
  return await bindingPromise;
}

async function loadDarwinRusageBinding(): Promise<DarwinRusageBinding | undefined> {
  try {
    const ffi = await import("bun:ffi");
    const library = ffi.dlopen("/usr/lib/libproc.dylib", {
      proc_pid_rusage: {
        args: [ffi.FFIType.int32_t, ffi.FFIType.int32_t, ffi.FFIType.ptr],
        returns: ffi.FFIType.int32_t
      }
    });
    // Keep the dlopen handle reachable for the process lifetime. Closing it
    // would invalidate the cached native symbol used by later samples.
    const procPidRusage = library.symbols.proc_pid_rusage;
    return {
      handle: library,
      procPidRusage: (pid, flavor, buffer) => procPidRusage(pid, flavor, buffer as never),
      pointer: (buffer) => ffi.ptr(buffer)
    };
  } catch {
    return undefined;
  }
}

function positivePID(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}
