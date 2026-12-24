/**
 * 玄武自己往手机信息流里写了一条消息时，告诉开着的网页和手机（ADR-XW-0104 §8）。
 *
 * 2026-12-23 #396：追问已经写进 app_messages，网页上开着的那段对话却一直停在旧内容，主人以为它没说话。
 * 写消息的地方很多（追问、交付、提醒、通知），大多拿不到总线，所以由写入的那一处统一通知。
 * 别的进程（独立的 Agentic Worker）用自己的连接写同一个库，通知不到这里的总线：网页连着时，每次心跳对一下最新那条变没变，补发同一条通知。
 * 叶子模块，不引用会话代码。
 */
import type { RunnerDatabase } from "../db/database.ts";
import type { EventBus } from "../events/bus.ts";

/** 手机和网页共用的那段对话（同 MOBILE_CONVERSATION_ID；这里写死是为了不引用它所在的模块，由测试保证两边一致）。 */
const CONVERSATION_ID = "xuanwu-mobile";
const buses = new WeakMap<RunnerDatabase, Set<EventBus>>();
/** 已经通知到哪一条。 */
const announced = new WeakMap<RunnerDatabase, string>();
/** 两次心跳之间不会写这么多条，只看最后这些就够，不随聊天记录变长而变慢。 */
const RECENT_ROWS = 50;

export function announceAppMessagesOn(db: RunnerDatabase, bus: EventBus): void {
  const known = buses.get(db);
  if (known) known.add(bus);
  else {
    buses.set(db, new Set([bus]));
    announced.set(db, latestNotice(db));
  }
}

/** 写在外层事务里时等提交之后再说：早说了，网页来读的时候还没有这条；回滚了就不说。 */
export function announceAppMessage(db: RunnerDatabase, messageId: string): void {
  const targets = buses.get(db);
  if (!targets) return;
  const announce = () => {
    if (!db.sqlite.query("select 1 from app_messages where id = ?").get(messageId)) return;
    publish(db, latestNotice(db));
  };
  if (db.sqlite.inTransaction) queueMicrotask(announce);
  else announce();
}

/** 网页事件流的心跳调用：最新那条不是通知过的，就补一次。没变化时只有一次小查询，不读对话。 */
export function catchUpAppMessages(db: RunnerDatabase): void {
  try {
    const latest = latestNotice(db);
    if (latest !== "" && latest !== announced.get(db)) publish(db, latest);
  } catch (error) {
    // 库正忙或正在关闭：不能弄断事件流，下次心跳再看。
    console.warn("[app-message] catch-up skipped:", error instanceof Error ? error.message : String(error));
  }
}

function publish(db: RunnerDatabase, latest: string): void {
  announced.set(db, latest);
  for (const bus of buses.get(db) ?? []) bus.publish({ type: "app.feed_changed", conversationId: CONVERSATION_ID });
}

/**
 * 玄武自己发的最新一条（对话回合里的回复 id 是 `<uuid>:n`，有自己的事件，不算）。
 * 连 rowid 带 id 一起记：最后一行删掉后 rowid 会被下一条重用，只比大小会漏。
 */
function latestNotice(db: RunnerDatabase): string {
  return db.sqlite.query<{ mark: string }, [number]>(`
    select n || ':' || id as mark from (select rowid as n, id, role from app_messages order by rowid desc limit ?)
    where role = 'xuanwu' and id not glob '????????-????-????-????-????????????:*' order by n desc limit 1
  `).get(RECENT_ROWS)?.mark ?? "";
}
