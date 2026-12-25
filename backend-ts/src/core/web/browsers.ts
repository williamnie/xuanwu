import { createHash, randomBytes, randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MINUTE } from "../clock.ts";
import { Refused } from "../turn.ts";

/** 码放多久、猜错几次作废。 */
const LIFE = 10 * MINUTE, TRIES = 5;
/** 浏览器最多肯记这么久，每次打开网页都往后续。 */
const KEEP_SECONDS = 400 * 24 * 3600;
/** 去掉了看着像的字：0 和 O，1 和 I、L。 */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const codeFile = (dir: string) => join(dir, "web-code.json");
function keep(file: string, value: unknown): void {
  writeFileSync(`${file}.new`, JSON.stringify(value, null, 1), { mode: 0o600 });
  chmodSync(`${file}.new`, 0o600);
  renameSync(`${file}.new`, file);
}

/** 出一个一次性的码，旧的作废。主人在自己的终端里跑 code.ts 时调，玄武的命令看不到这个目录，拿不到也造不出。 */
export function newCode(dir: string, at = Date.now()): string {
  mkdirSync(dir, { recursive: true });
  const code = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  keep(codeFile(dir), { hash: hashOf(code), until: at + LIFE, wrong: 0 });
  return code.match(/.{4}/g)!.join("-");
}

interface Browser { id: string; hash: string; name: string; at: number }

/** 主人认过的浏览器。凭据放在浏览器的 cookie 里，这里只存指纹。 */
export class Browsers {
  private list: Browser[];
  private readonly file: string;
  constructor(private readonly dir: string) {
    this.file = join(dir, "browsers.json");
    this.list = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) as Browser[] : [];
  }

  all(): Array<Omit<Browser, "hash">> { return this.list.map(({ id, name, at }) => ({ id, name, at })); }

  /** 用掉一个码。不对就抛 Refused。 */
  spend(given: string): void {
    const file = codeFile(this.dir);
    const code = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as { hash: string; until: number; wrong: number } : undefined;
    if (!code || Date.now() > code.until) throw new Refused("这个码没有或者过期了，再运行一次拿新的");
    if (hashOf(plain(given)) !== code.hash) {
      if (code.wrong + 1 >= TRIES) rmSync(file); else keep(file, { ...code, wrong: code.wrong + 1 });
      throw new Refused("码不对，看清楚再填；错五次就作废");
    }
    rmSync(file);
  }

  /** 码对了就记下这个浏览器，返回它以后要带的凭据。 */
  enter(given: string, agent: string): string {
    this.spend(given);
    const token = randomBytes(32).toString("base64url");
    const name = [/Edg\//.test(agent) ? "Edge" : /Chrome\//.test(agent) ? "Chrome" : /Firefox\//.test(agent) ? "Firefox" : /Safari\//.test(agent) ? "Safari" : "浏览器", /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : ""].filter(Boolean).join("，");
    this.save([...this.list, { id: randomBytes(6).toString("hex"), hash: hashOf(token), name, at: Date.now() }]);
    return token;
  }

  /** 带着的凭据对得上，返回是哪个。 */
  owner(request: Request, port: number): { id: string; cookie: string } | undefined {
    const token = (request.headers.get("cookie") ?? "").split(/;\s*/).find(one => one.startsWith(`${cookieName(port)}=`))?.slice(cookieName(port).length + 1);
    const hash = token && hashOf(token), one = hash ? this.list.find(browser => browser.hash === hash) : undefined;
    return one && { id: one.id, cookie: cookieOf(token!, port) };
  }

  remove(id: string): void {
    if (!this.list.some(one => one.id === id)) throw new Refused("没有这个浏览器");
    this.save(this.list.filter(one => one.id !== id));
  }
  private save(list: Browser[]): void { this.list = list; keep(this.file, list); }
}

/** 同一台电脑上别的端口也会收到，所以名字里带上端口，免得互相盖掉。 */
const cookieName = (port: number) => `xuanwu_${port}`;
export const cookieOf = (token: string, port: number): string => `${cookieName(port)}=${token}; Path=/; Max-Age=${KEEP_SECONDS}; HttpOnly; SameSite=Strict`;
