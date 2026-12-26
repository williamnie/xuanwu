import { readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { dayKey, MINUTE } from "../clock.ts";
import { packaged } from "../release.ts";
import { archive, type Location } from "./archive.ts";

export interface BackupStatus { last?: number; error?: string; /** 像是带着密钥，没备的文件。 */ skipped?: string[] }

/** 第一次启动、跨过本地零点或睡醒后补一份。不要在收消息的线程上跑 VACUUM。 */
export class DailyBackup {
  status: BackupStatus = {};
  private running?: Promise<void>;
  private retryAt = 0;
  private stopped = false;
  constructor(private readonly where: Location, private readonly changed: () => void) {}

  check(now = Date.now()) {
    if (this.stopped || this.running) return this.running;
    if (this.status.error ? now < this.retryAt : this.status.last && dayKey(this.status.last) === dayKey(now)) return;
    this.running = this.work(now).then(status => {
      this.status = { ...status, last: status.last ?? this.status.last };
      this.retryAt = status.error ? now + 30 * MINUTE : 0;
      this.running = undefined;
      if (!this.stopped) this.changed();
    });
    return this.running;
  }
  private work(now: number) {
    return new Promise<BackupStatus>(resolve => {
      let worker: Worker | undefined;
      const finish = (status: BackupStatus) => { worker?.terminate(); resolve(status); };
      const failed = () => finish({ error: "备份程序没跑完，稍后会再试" });
      try {
        worker = new Worker(packaged ? join(dirname(Bun.main), "backup/worker.js") : new URL("./worker.ts", import.meta.url).href);
        worker.onmessage = event => finish(event.data);
        worker.onerror = failed;
        worker.postMessage({ where: this.where, now });
      } catch { failed(); }
    });
  }
  stop() { this.stopped = true; return this.running; }
}

/** 跟数据目录一样，别让本地命令读写备份或刚改名留存的旧目录。 */
export function hiddenCopies(where: Location) {
  const hidden: string[] = [];
  try { hidden.push(archive(where, true) + "/"); } catch { /* 备份失败会报给网页，不能挡住启动 */ }
  const parent = dirname(where.dir);
  try {
    for (const item of readdirSync(parent, { withFileTypes: true })) {
      if (item.isDirectory() && item.name.startsWith(basename(where.dir) + ".before-")) hidden.push(join(parent, item.name) + "/");
    }
  } catch { /* 父目录不一定允许列举 */ }
  return hidden;
}
