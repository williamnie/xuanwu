import type { Core } from "../core.ts";
import type { Store } from "../db.ts";
import type { Mail } from "../inbox.ts";
import type { Remembered } from "../memory.ts";
import { fromGmail, Refused, type Turn } from "../turn.ts";
import { digest } from "./store.ts";

export type MemoryBasis = {
  category: "observation" | "practice" | "inference" | "preference";
  scope?: Buffer; inbox?: number;
};
export const categoryNames = { observation: "原话", practice: "过去做法", inference: "推断，待核实", preference: "主人确认" };

export function saveBasis(db: Store, id: number, at: number, basis: MemoryBasis, replace: number[] = []) {
  db.run(`insert into memory_basis(memory_id,category,scope,inbox_id,recorded_at) values(?,?,?,?,?)
    on conflict(memory_id) do update set category=excluded.category,scope=excluded.scope,inbox_id=excluded.inbox_id,
    recorded_at=excluded.recorded_at`, id, basis.category, basis.scope ?? null, basis.inbox ?? null, at);
  for (const old of replace) db.run("update memory_basis set replaced_by=?,removed_at=? where memory_id=?", id, at, old);
}

export function trustedMail(core: Core, turn: Turn): Mail[] {
  if (turn.job || turn.void || (turn.from !== "owner" && turn.from !== "other") || !turn.mails.length || turn.mails.some(fromGmail)) return [];
  const rows = turn.mails.slice(-12).map(m => {
    const row = core.store.get<Mail>("select * from inbox where id=?", m.id);
    if (!row || row.who !== turn.from || row.who !== m.who || row.sender !== m.sender || row.channel !== m.channel ||
      row.body !== m.body || row.owner_device !== m.owner_device || row.key !== m.key || row.received_at !== m.received_at) return;
    return row;
  });
  return rows.every((r): r is Mail => !!r) ? rows : [];
}
function personScope(db: Store, mail: Mail) {
  if (!mail.sender || !/^[^:]+:.+/.test(mail.sender)) return;
  const identities = db.all(`select distinct s.source,s.account_key,s.chat_key,s.actor_key from source_events s
    join source_inbox i on i.source_id=s.id where i.inbox_id=? and s.kind='chat' and s.origin='other' and s.unavailable is null`, mail.id);
  if (identities.length === 1) {
    const row = identities[0];
    return digest(row.source, row.account_key, row.chat_key, row.actor_key, mail.sender);
  }
  if (!identities.length && !mail.key) return digest("inbox", mail.channel, mail.sender);
}

export function rememberForTurn(core: Core, turn: Turn, kind: "owner" | "fact", text: string, replace: number[] = []) {
  const mail = trustedMail(core, turn).at(-1), owner = mail?.who === "owner";
  if (!owner && (kind === "owner" || replace.length)) throw new Refused("只有主人能改偏好或更正原来的记忆");
  if (turn.job || turn.void) throw new Refused("这个回合不能改记忆");
  const quoted = !!mail && !!text.trim() && mail.body.includes(text.trim());
  const category = owner && (kind === "owner" || replace.length) ? "preference"
    : quoted ? "observation" : turn.from === "result" ? "practice" : "inference";
  return core.memory.save(kind, text, owner ? "主人说的" : "来自" + turn.name, replace, {
    category, inbox: mail?.id, scope: mail?.who === "other" ? personScope(core.store, mail) : undefined,
  });
}

export function forgetForTurn(core: Core, turn: Turn, ref: string) {
  if (trustedMail(core, turn).at(-1)?.who !== "owner") throw new Refused("只有主人能删除记忆");
  core.memory.drop(ref, true);
}

// 取用时再看原件是否撤回。没有可核实来源的历史推断不带到别人的上下文。
export function visibleMemory(db: Store, row: Remembered, mail: Mail) {
  const basis = db.get("select * from memory_basis where memory_id=?", row.id);
  if (!basis) return mail.who === "owner";
  if (basis.removed_at !== null) return false;
  if (basis.inbox_id && (!db.get("select 1 from inbox where id=?", basis.inbox_id) || db.get(`
    select 1 from source_inbox i join source_events s on s.id=i.source_id
    where i.inbox_id=? and (s.unavailable is not null or exists (select 1 from knowledge_sources k where k.source_id=s.id and k.conflict=1) or exists (
      select 1 from source_events newer where newer.source=s.source and newer.account_key=s.account_key
        and newer.kind=s.kind and newer.native_id=s.native_id and newer.id>s.id))`, basis.inbox_id))) return false;
  if (mail.who === "owner") return true;
  const scope = personScope(db, mail);
  return !!scope && !!basis.scope && scope.equals(basis.scope) && row.kind === "fact";
}
