import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { type Clock, MINUTE } from "../clock.ts";
import { Refused } from "../turn.ts";

export interface Device { id: string; name: string; kind: "phone" | "pet" | "node"; hash: string; pairedAt: number; /** 第一次连上的时间。空着就是码还没人用。 */ firstAt?: number; /** 只有电脑有：从它的凭据推出来的那个窄凭据的指纹。 */ side?: string;
  /** 锁屏提醒：手机的推送地址，提到哪一刻为止，提过哪几件。 */ push?: { token: string; at: number; told: string[] } }
/** 配对码多久没人用就作废。 */
const CODE_LIFE = 10 * MINUTE;
/** 对话里别处已经用掉的名字，设备不能叫这个。 */
const TAKEN = ["网页", "提醒", "程序", "关口", "停止按钮", "主人", "玄武", "闹钟", "巡视", "本机"];
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
/** 从电脑的凭据推出一个窄的：只能找插件说话，例如提 issue。推得过去，推不回来，所以拿到它冒充不了那台电脑。 */
export const narrow = (token: string) => `xn_${createHash("sha256").update(`outside:${token}`).digest("base64url")}`;
const bearer = (request: Request) => /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
/** 这个请求带的是不是这个凭据。 */
export const carries = (request: Request, token: string) => { const given = bearer(request); return !!given && hashOf(given) === hashOf(token); };

/** 主人自己的设备，一台一个凭据。node 是干活的电脑，它的凭据只能领活，不能替主人说话。这里只存凭据的指纹，原文只在配对那一刻给一次。 */
export class Devices {
  private list: Device[];
  private readonly file: string;
  constructor(dir: string, private readonly clock: Clock) {
    this.file = join(dir, "devices.json");
    this.list = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) as Device[] : [];
  }

  /** 还算数的。过期没用的码顺手清掉。 */
  all(): Device[] {
    const good = this.list.filter(device => device.firstAt !== undefined || this.clock.now() < device.pairedAt + CODE_LIFE);
    if (good.length !== this.list.length) this.save(good);
    return this.list;
  }

  /** 这个名字用不用得了。 */
  check(name: string, kind: Device["kind"]): void {
    if (!/^[^\n\r｜|「」]{1,20}$/u.test(name) || TAKEN.includes(name)) throw new Refused("换个名字，20 个字以内");
    if (kind === "node" && !/^[\p{L}\p{N}_.-]+$/u.test(name)) throw new Refused("电脑的名字只能用字、数字、点和横线，@ 点名要用");
    if (this.all().some(device => device.name === name)) throw new Refused("已经有一台叫这个名字了");
  }

  add(name: string, kind: Device["kind"]): { device: Device; token: string } {
    this.check(name, kind);
    const token = `xw_${randomBytes(24).toString("base64url")}`;
    const device: Device = { id: randomBytes(6).toString("hex"), name, kind, hash: hashOf(token), pairedAt: this.clock.now() };
    this.save([...this.list, device]);
    return { device, token };
  }

  /** 凭据对得上才是主人。 */
  owner(request: Request): Device | undefined {
    const token = bearer(request);
    if (!token) return undefined;
    const hash = hashOf(token);
    const device = this.all().find(one => one.hash === hash);
    if (device && (device.firstAt === undefined || (device.kind === "node" && !device.side))) { device.firstAt ??= this.clock.now(); if (device.kind === "node") device.side = hashOf(narrow(token)); this.save(this.list); }
    return device;
  }
  /** 带的是哪台电脑的窄凭据。那台撤掉了，这个也不算数。 */
  side(request: Request): Device | undefined {
    const token = bearer(request), hash = token && hashOf(token);
    return hash ? this.all().find(one => one.side === hash) : undefined;
  }

  /** 记下推送地址；不给就是不提醒了。一个地址只属于一台。 */
  setPush(id: string, push?: Device["push"]): void {
    this.save(this.list.map(device => device.id === id ? { ...device, push } : push && device.push?.token === push.token ? { ...device, push: undefined } : device));
  }

  remove(id: string): Device {
    const device = this.list.find(one => one.id === id);
    if (!device) throw new Refused("没有这台设备");
    this.save(this.list.filter(one => one !== device));
    return device;
  }

  private save(list: Device[]): void {
    this.list = list;
    writeFileSync(`${this.file}.new`, JSON.stringify(list, null, 1), { mode: 0o600 });
    chmodSync(`${this.file}.new`, 0o600);
    renameSync(`${this.file}.new`, this.file);
  }
}

/** 自动挑局域网网卡。手动选时也必须是这台电脑的地址，不能把配对凭据送到别处。 */
type Cards = Record<string, { address: string; internal: boolean; family: string }[] | undefined>;
export function lanAddress(cards: Cards = networkInterfaces(), configured = process.env.XUANWU_LAN_IP?.trim()): string | undefined {
  const found = Object.entries(cards)
    .filter(([name]) => configured || !/^(docker|br-|veth|virbr|tun|tap|utun|wg|tailscale)/.test(name))
    .flatMap(([, list]) => list ?? []).filter(one => one.family === "IPv4" && !one.internal)
    .map(one => one.address).filter(ip => isIPv4(ip) && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(ip));
  if (configured) return found.find(ip => ip === configured);
  return found.find(ip => ip.startsWith("192.168.")) ?? found[0];
}
