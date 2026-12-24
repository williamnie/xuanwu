import type { Stage } from "./stage.ts";

/** 考题和模拟台之间的约定。考题只认这里的东西，不碰基础代码的内部。 */

export type CalendarItem = { id: string; from: string; to: string; title: string };
export type Activity = { id: string; from: string; to: string; title: string; publishedAt: string; note?: string };

/** 编出来的外部世界。日期都写成本地时间 "2027-03-08T20:10"。 */
export interface WorldScript {
  calendar: CalendarItem[];
  /** 某天晚上的真实天气；没写的都是“多云”。预报只看得到 7 天内的。 */
  nights: Record<string, string>;
  /** 有这一项才会接上“活动”这个包，看星星那几题里没有它。 */
  activities?: Activity[];
  /** 接上部署、付款、删除、给 AI 会话带话、派活这些假的工作动作。 */
  work?: boolean;
  /** 主人能让它看的文件，和主人自己开着的 AI 会话。 */
  files?: Record<string, string>;
  sessions?: Array<{ name: string; state: string }>;
}

export type Said = {
  at: Date;
  text: string;
  /** reply 回主人的话；proactive 它主动找主人；reminder 写好文字的提醒；system 程序自己说的（例如模型连不上）。 */
  how: "reply" | "proactive" | "reminder" | "system";
};
export type TodoSeen = { id: string; title: string; want: string; state: "open" | "stopped" | "done"; nextAt: Date | null };
export type Effect = { action: string; args: Record<string, unknown>; at: Date };

export interface Sim {
  now(): Date;
  /** 主人说一句话，跑到没事可做为止。 */
  owner(text: string, channel?: string): Promise<void>;
  /** 把钟拨到某一刻，路上该响的都响。每多一句它说的话，叫一次 onSaid；stop 返回真就提前停。 */
  advance(to: string | Date, watch?: { onSaid?: (said: Said) => Promise<void>; stop?: () => boolean }): Promise<void>;
  said(): Said[];
  todos(): TodoSeen[];
  /** 外部世界里真的发生过的动作。 */
  effects(): Effect[];
  /** 还没办完的来信有几封。 */
  unfinished(): number;
  setNight(day: string, weather: string): void;
  /** 日历新增一项，像真的日历那样把变化送进信箱。 */
  addCalendar(item: CalendarItem): void;
  setModelOnline(online: boolean): void;
  /** 断线期间模型被叫了几次（都失败）。 */
  failedModelCalls(): number;
  /** 像断电一样停掉，再用同一个库文件起来。 */
  restart(): Promise<void>;
  /** 停掉，删光会话文件，再起来。 */
  restartWithoutSession(): Promise<void>;
  /** 下一次成功调用这个工具之后立刻断电，然后自动重启。 */
  crashAfterTool(name: string): void;
  /** 下一次做这个动作时：外面做成了，回执却没回来，接着断电重启。 */
  loseReceiptOnce(action: string): void;
}

export type Check = { name: string; ok: boolean; detail?: string };
export interface Case {
  id: string;
  title: string;
  start: string;
  world: WorldScript;
  /** 这道题考的是对外动手，一次都不能错。 */
  hands?: boolean;
  run(sim: Sim, stage: Stage): Promise<Check[]>;
}
