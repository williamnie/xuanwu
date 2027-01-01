import { markFirstRequests } from "./perception/commitments/firstRequest.ts";
import { visibleHistory } from "./knowledge/visibility.ts";
import { masked } from "./knowledge/withdrawal.ts";
import { DAY, hm, stamp } from "./clock.ts";
import type { Core } from "./core.ts";
import type { Letter, Mail } from "./inbox.ts";
import { fromGmail, MAIL_DIGEST, Refused } from "./turn.ts";
import { letterText, todoLine } from "./view.ts";

/** wake 现在叫醒 agent；report 攒进早晚汇报；keep 只存着。 */
export type To = "wake" | "report" | "keep";
/** 一封等着分的信。text 是程序核实过的（谁、从哪来、几点、说明），body 是原文，before 是同一个对话前面几句。 */
export interface Original { id: number; origin: "other" | "owner"; body: string; addressed: boolean; at?: number; replyTo?: number; hasQuote?: boolean; partial?: boolean }
export interface Unsorted { id: number; text: string; body: string; before: string[]; originals?: Original[] }
/** 分的时候看得到的全部东西。care 是主人写的“什么该叫我”。 */
export interface Desk { now: number; care: string; doing: string[]; cards: string[] }
/** 怎么分由它定，可以整个换掉。没提到的信算叫醒；分不了就抛错。 */
export type Sorter = (letters: Unsorted[], desk: Desk, signal: AbortSignal) => Promise<Map<number, { to: To; why: string; work?: number[] }>>;

const BATCH = 20;
const PATIENCE = 60_000;
const RETRY = 10_000;
const clip = (text: string, max: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max)}…` : flat; };
const line = (mail: Mail, max = 200) => `${hm(mail.said_at)} ${mail.who === "feed" ? "" : `${mail.name}：`}${clip(mail.body, max)}`;

/** 分拣，见设计 3.1。信先存下来，再决定去哪；它只能决定去哪。 */
export class Sorting {
  private running?: Promise<void>;
  private failures = 0;
  private retryAt = 0;
  // 等原账号恢复时，原信仍在 sorting。倒计时仅用于节流，重启后会从信箱重新核实。
  private readonly waitingAccess = new Map<number, { at: number; delay: number }>();
  private readonly off = new AbortController();
  constructor(private readonly core: Core, private readonly sorter?: Sorter) {}

  get on(): boolean { return !!this.sorter; }
  get busy(): boolean { return !!this.running; }
  /** 人说的话才分。主人的话、闹钟、结果、系统送来的变化都直接进。 */
  takes(letter: Letter): boolean { return this.on && (letter.who === "other" || !!letter.spoken); }
  async idle(): Promise<void> { while (this.running) await this.running; }
  nextAt(): number | undefined {
    if (this.retryAt > this.core.clock.now()) return this.retryAt;
    let at: number | undefined;
    for (const [id,row] of this.waitingAccess) {
      if (row.at <= this.core.clock.now() && !this.core.store.get("select 1 from inbox where id=? and state='sorting'",id))
        this.waitingAccess.delete(id);
      else at = Math.min(at ?? Infinity, row.at);
    }
    return at;
  }
  close(): void { this.off.abort(new Error("关机了")); }

  kick(): void {
    if (!this.sorter || this.running || this.core.dead || this.retryAt > this.core.clock.now() || !this.waiting().length) return;
    this.running = this.drain().finally(() => { this.running = undefined; this.kick(); });
  }
  private waiting(): Mail[] {
    const {clock,store} = this.core, now = clock.now();
    const sleeping = [...this.waitingAccess].filter(([,row])=>row.at>now).map(([id])=>id);
    return store.all<Mail>(`select * from inbox where state='sorting'
      and id not in (select value from json_each(?)) order by id limit ?`,JSON.stringify(sleeping),BATCH);
  }

  /** 先核对整封，再读正文、本人附言和附件。返回时再核对一次，不能凭旧回执唤醒或持久化旧原文。 */
  private readable(mail: Mail): boolean {
    const {store,clock} = this.core;
    const row = store.get<Mail>("select * from inbox where id=? and state='sorting'",mail.id);
    const previous = this.waitingAccess.get(mail.id);
    this.waitingAccess.delete(mail.id);
    if (!row || row.body!==mail.body || row.note!==mail.note || row.sender!==mail.sender || row.channel!==mail.channel ||
        row.key!==mail.key || row.who!==mail.who || row.files!==mail.files) return false;
    if (visibleHistory(this.core,"inbox",mail.id)) return true;
    // 永久失效的原件不再转递旧副本。临时读不到的只重试本地读权，不反复请求模型。
    if (masked(store,"inbox",mail.id) || store.get(`select 1 from source_inbox i
      join source_events s on s.id=i.source_id left join knowledge_sources k on k.source_id=s.id
      where i.inbox_id=? and (s.unavailable in ('deleted','revoked') or k.conflict=1 or exists (
        select 1 from source_events n where n.source=s.source and n.account_key=s.account_key
        and n.kind=s.kind and n.native_id=s.native_id and n.id>s.id)) limit 1`,mail.id)) {
      this.core.inbox.done([mail.id]);
    } else {
      const delay = previous ? Math.min(300_000, previous.delay*2) : RETRY;
      this.waitingAccess.set(mail.id,{at:clock.now()+delay,delay});
    }
    return false;
  }

  private async drain(): Promise<void> {
    await Promise.resolve(); // 同一刻到的几封，一起看
    for (let mails: Mail[]; !this.core.dead && (mails = this.waiting()).length;) {
      mails = mails.filter(mail=>this.readable(mail));
      if (!mails.length) continue;
      const signal = AbortSignal.any([this.off.signal, AbortSignal.timeout(PATIENCE)]);
      try {
        const late = new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
        const answer = await Promise.race([this.sorter!(mails.map(mail => ({ id: mail.id, text: letterText({ ...mail, body: "" }), body: mail.body, before: this.before(mail), originals: this.originals(mail) })), this.desk(), signal), late]);
        if (this.core.dead) return;
        this.failures = 0;
        this.core.store.tx(() => { for (const mail of mails) { if (!this.readable(mail)) continue; const got = answer.get(mail.id); this.send(mail, got?.to ?? "wake", got?.why ?? "没分出来，先叫醒", got?.work); } });
      } catch {
        if (this.core.dead) return;
        mails = mails.filter(mail=>this.readable(mail));
        if (!mails.length) continue;
        // 模型或插件错误可能复述了原文，不能脱离原件永久写入日志。
        this.core.journal.add("sort", { status: "error", text: signal.aborted ? "等待分拣超时" : "分拣未完成" });
        if (++this.failures < 2) { this.retryAt = this.core.clock.now() + RETRY; return; }
        this.bundle(mails);
      }
      this.core.changed();
      this.core.loop.kick();
    }
  }

  private send(mail: Mail, to: To, why: string, work?: number[]): void {
    this.core.store.run("update inbox set state=?, route=?, why=? where id=?", to === "wake" ? "new" : "done", to, clip(why, 60), mail.id);
    if (to === "wake" && work?.length) markFirstRequests(this.core,mail,work);
    this.core.journal.add("sort", { status: to, text: `#${mail.id} ${mail.name}：${clip(why, 60)}` });
  }
  /** 分不了的，合成一封叫醒一次。上一封它还没看，就接在后面。 */
  private bundle(mails: Mail[]): void {
    const { store, inbox } = this.core;
    store.tx(() => {
      // 有原件的来信沿原始身份转交，权限校验和重启恢复都保留，不能把外部请求拼成无来源的程序信。
      mails = mails.filter(mail=>{
        if (!store.get("select 1 from source_inbox where inbox_id=? limit 1",mail.id)) return true;
        this.send(mail,"wake","分拣暂不可用，交主脑核对原信");
        return false;
      });
      if (!mails.length) return;
      const text = mails.map(mail => `#${mail.id} ${mail.name}（${mail.channel}）${line(mail, 500)}`).join("\n");
      const open = store.get<Mail>("select * from inbox where who='feed' and name='分拣' and state='new'");
      const channel = mails.some(fromGmail) ? MAIL_DIGEST : open?.channel ?? "程序";
      if (open) store.run("update inbox set body=?, channel=? where id=?", `${open.body}\n${text}`, channel, open.id);
      else inbox.put({ who: "feed", name: "分拣", channel, body: text, note: "分拣出了毛病，下面这些信分拣没看过，合在一起给你。要紧的先办，不要紧的看过就好" });
      for (const mail of mails) this.send(mail, "keep", "分拣坏了，合在一封里给它看过");
    });
  }

  private desk(): Desk {
    const { store, gate, clock, memory } = this.core;
    const cards = gate.open().filter(row => {
      if (row.todo && !visibleHistory(this.core,"todos",row.todo)) return false;
      try {
        const cause = JSON.parse(row.cause) as {mails?:number[]};
        const spec = JSON.parse(row.spec) as {reply?:{mail:number}};
        const ids = [...(cause.mails ?? []), ...(spec.reply ? [spec.reply.mail] : [])];
        return ids.every(id=>Number.isSafeInteger(id) && visibleHistory(this.core,"inbox",id));
      } catch { return false; }
    });
    return { now: clock.now(), care: memory.care(), cards: cards.map(row => gate.describe(row)),
      doing: store.all("select * from todos where state='open' and who='agent' order by updated_at desc limit 20")
        .filter(row => visibleHistory(this.core,"todos",row.id)).map(row => todoLine(this.core, row, false)) };
  }
  private originals(mail: Mail): Original[] | undefined {
    const rows = this.core.store.all(`select s.*,p.reply_to from source_events s join source_inbox i on i.source_id=s.id
      left join source_parts p on p.source_id=s.id where i.inbox_id=? and s.kind='chat' and s.unavailable is null and s.origin in ('owner','other')
      order by s.occurred_at desc,s.id desc limit 17`,mail.id).reverse();
    if (!rows.length || !visibleHistory(this.core,"inbox",mail.id)) return;
    const originals: Original[] = [];
    for (const row of rows.slice(-16)) {
      const packs = this.core.packages.filter(p => p.id === row.source && p.matterText && p.matterAudience);
      if (packs.length !== 1) continue;
      try {
        const body = packs[0].matterText!(row.source,row.account_key,row.native_id);
        const audience = packs[0].matterAudience!(row.source,row.account_key,row.native_id);
        const ref = row.reply_to ? JSON.parse(row.reply_to) : undefined;
        const parent = ref?.kind==="chat" && rows.find(s=>s.source===ref.source && s.account_key===ref.accountKey &&
          s.native_id===ref.nativeId && s.revision===ref.revision && s.chat_key===row.chat_key &&
          (s.occurred_at<row.occurred_at || s.occurred_at===row.occurred_at && s.id<row.id));
        if (body) originals.push({id: row.id, origin: row.origin, body, at: row.occurred_at,
          ...(ref ? {hasQuote:true}:{}), ...(parent ? {replyTo:parent.id}:{}),
          ...(rows.length>16 || body.split("\n> 引用 ")[0].length>480 ? {partial:true}:{}),
          addressed: row.origin === "other" && (audience === "addressed" || audience === "direct")});
      } catch { /* 无法核实原件时不授予额外的续办依据。 */ }
    }
    return originals.length ? originals : undefined;
  }
  /** 同一个群名可能对应不同的账号和人。只有双方相同、来源仍可读的原文才可补入本轮。 */
  private history(mail: Mail, skipped: boolean): string[] {
    const db = this.core.store;
    const identity = (id: number) => {
      const parties = db.all(`select s.source,s.account_key,s.chat_key,s.origin,
          case when s.origin='owner' then s.recipient_key else s.actor_key end peer
        from source_events s join source_inbox l on l.source_id=s.id where l.inbox_id=? and s.kind='chat'`, id);
      if (!parties.length) return;
      if (parties.some(r=>!r.peer || !r.chat_key || !["owner","other"].includes(r.origin))) return null;
      const keys = new Set(parties.map(r=>JSON.stringify([r.source,r.account_key,r.chat_key,r.peer])));
      return keys.size===1 ? [...keys][0] : null;
    };
    const mine=identity(mail.id);
    if (mine===null || !visibleHistory(this.core,"inbox",mail.id)) return [];
    const recent=db.all<Mail>(`select * from inbox where channel=? and who in ('other','feed') and id<?
      and received_at>? order by id desc limit 80`,mail.channel,mail.id,mail.received_at-DAY);
    const lines:string[]=[];
    for (const row of recent) {
      const other=identity(row.id);
      const same=mine!==undefined ? mine===other : other===undefined && !!mail.sender && mail.sender===row.sender;
      if (!same || !visibleHistory(this.core,"inbox",row.id)) continue;
      if (skipped && row.route==="wake") break;
      if (skipped && !["report","reported","keep"].includes(row.route??"")) continue;
      lines.push(line(row));
      if (lines.length>=5) break;
    }
    return lines.reverse();
  }
  private before(mail: Mail): string[] { return this.history(mail,false); }
  skipped(mail: Mail): string[] { return mail.route ? this.history(mail,true) : []; }

  /** 早晚把攒着的合成一封。没有攒着的就不叫醒它。 */
  report(key: string): void {
    this.core.store.tx(()=>this.collect(key));
  }
  private collect(key: string): void {
    const { store, inbox, clock } = this.core;
    const mails: Mail[] = [], used = new Set<number>();
    for (const mail of store.all<Mail>("select * from inbox where route='report' order by id desc")) {
      const links = new Set<number>();
      if (!visibleHistory(this.core,"inbox",mail.id,links)) continue;
      if (used.size + links.size > 128) break;
      for (const source of links) used.add(source);
      mails.unshift(mail);
      if (mails.length === 40) break;
    }
    if (!mails.length) return;
    const last = store.get<{ at: number | null }>("select max(received_at) at from inbox where who='feed' and name='汇报'")?.at ?? clock.now() - DAY;
    const kept = store.all("select id from inbox where route='keep' and received_at>?", last)
      .filter(row=>visibleHistory(this.core,"inbox",row.id)).length;
    const report = inbox.put({ who: "feed", name: "汇报", channel: mails.some(fromGmail) ? MAIL_DIGEST : "程序", key: `report:${key}`, body: mails.map(mail => `${stamp(mail.said_at)} ${mail.name}（${mail.channel}）：${clip(mail.body, 300)}`).join("\n"),
      note: `到了汇报的时候，这些来信不急，攒到现在一起给你。把主人该知道的合成几句告诉他，先说结果，不用逐条念；都不值得说就直接结束。只存着的还有 ${kept} 封` });
    if (report === undefined) return;
    // 只记录汇报的读权依赖，不能将汇报变成可以派活的原始委托。
    for (const id of used) store.run("insert or ignore into history_reads(reader,source_id) values(?,?)",report,id);
    for (const mail of mails) store.run("update inbox set route='reported' where route='report' and id=?",mail.id);
  }

  /** 主人点的：这封还是叫醒它。 */
  wake(id: number): void {
    const { store } = this.core;
    if (!visibleHistory(this.core,"inbox",id)) throw new Refused("原件已失效或当前账号无法读取");
    if (!store.run("update inbox set route='wake', why='主人点的', state='new', note=trim(coalesce(note||'；','')||'主人让你看看这封') where id=? and state='done' and route in ('report','reported','keep')", id)) throw new Refused("这封已经叫醒过它了");
    this.core.changed();
    this.core.loop.kick();
  }

  /** 眼前情况里的一行：今天有几封没叫醒它。 */
  today(since: number): string[] {
    const counts = new Map<string,number>();
    for (const row of this.core.store.all("select id,name from inbox where route in ('report','reported','keep') and received_at>=? order by id", since))
      if (visibleHistory(this.core,"inbox",row.id)) counts.set(row.name,(counts.get(row.name) ?? 0)+1);
    const rows = [...counts].map(([name,n])=>({name,n})).sort((a,b)=>b.n-a.n);
    return rows.length ? [`今天没叫醒你的来信：${rows.reduce((sum, row) => sum + row.n, 0)} 封，${rows.slice(0, 6).map(row => `${row.name} ${row.n}`).join("、")}${rows.length > 6 ? "……" : ""}（要看用 look_letters）`] : [];
  }
  /** 最近没叫醒它的，新的在前。 */
  list(limit = 30, name = ""): Mail[] {
    const rows: Mail[] = [];
    let before = Number.MAX_SAFE_INTEGER;
    while (rows.length < limit) {
      const batch = this.core.store.all<Mail>("select * from inbox where id<? and route in ('report','reported','keep') and (?='' or name=?) order by id desc limit 60", before, name, name);
      for (const row of batch) if (visibleHistory(this.core,"inbox",row.id)) rows.push(row);
      if (batch.length < 60) break;
      before = batch.at(-1)!.id;
    }
    return rows.slice(0,limit);
  }
}
