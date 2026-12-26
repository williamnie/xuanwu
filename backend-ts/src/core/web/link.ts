/** 一条一直开着的连接。over 是彻底断了，不会自己重连。 */
export interface Wire { onmessage: ((event: { data: string }) => void) | null; onerror: (() => void) | null; over(): boolean; close(): void }

interface Options {
  /** 这个标签页现在看不看得见。 */
  seen(): boolean;
  /** 先问一声认不认得这个浏览器。不认得就返回拿码的命令。 */
  ask(): Promise<string | undefined>;
  open(): Wire;
  got(text: string): void;
  lost(): void;
  stranger(command: string): void;
  later(work: () => void): void;
}

/**
 * 看得见才连着。浏览器对同一个地址最多开 6 条连接，每个标签页都占一条的话，
 * 开到第 7 个，取正文、点按钮就全卡住了。返回的那个，打开时和切换标签页时都叫一次。
 */
export function keepLinked(o: Options): () => Promise<void> {
  let wire: Wire | undefined, strange = false;
  const drop = () => { wire?.close(); wire = undefined; };
  return async function link(): Promise<void> {
    if (strange) return; // 正在填码，切去终端再回来，别把填了一半的冲掉
    if (!o.seen()) return drop();
    const command = await o.ask();
    if (command !== undefined) { if (!strange) { strange = true; drop(); o.stranger(command); } return; }
    if (!o.seen() || (wire && !wire.over())) return;
    const mine = wire = o.open();
    mine.onmessage = event => { if (mine === wire) o.got(event.data); };
    // 玄武重启过，或者这个浏览器被撤掉了，过一会儿再问。
    mine.onerror = () => { if (mine !== wire) return; o.lost(); o.later(() => void link()); };
  };
}
