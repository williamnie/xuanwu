import { MINUTE } from "../../clock.ts";
import type { Core } from "../../core.ts";
import { printOf, type Cause } from "../../gateRows.ts";
import type { Mail } from "../../inbox.ts";
import type { PhoneDevice } from "../../package.ts";
import { subjectVersion } from "../../subjects.ts";
import { parseRef, Refused } from "../../turn.ts";
import type { EffectSource, ReleaseProfile } from "./effectTypes.ts";

const liveFor = 120 * MINUTE;
const stop = /别推|不要推|暂不推|先不推|只改本地|改完(?:先|要)问我/;
function names(text: string, value: string) {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s"'“”‘’\\x60])${literal}(?=$|[\\s"'“”‘’\\x60，。；？！、,.!?;])`).test(text);
}
export interface ConditionalGrant { originId: number; mailId: number; words: string; device: PhoneDevice; until: number; key: string; cause: Cause }

/** 一次明确交代只认原设备的原话、确切仓库和目标，核实完成才把许可绑到这一版。 */
export class ConditionalPush {
  constructor(private readonly core: Core, private readonly trusted: (id: string) => boolean) {
    core.store.run(`create table if not exists delivery_conditional_push (
      origin integer primary key, delivery_id text not null, rev integer not null, origin_mail integer not null,
      binding text not null, effect_id text unique, started_at integer not null
    )`);
  }

  eligible(source: EffectSource, profile: ReleaseProfile): ConditionalGrant | undefined {
    if (source.nodeId !== "local" || source.limit !== "push" || source.askBeforeShip || profile.trigger !== "none") return undefined;
    const { core } = this, { store, clock, gate } = core, now = clock.now();
    const row = store.get<{ request_json: string }>("select request_json from deliveries where delivery_id=? and rev=? and candidate_id=? and phase='ready'",
      source.deliveryId, source.rev, source.candidateId);
    const request = row && JSON.parse(row.request_json) as { act: string; source: string; from: { todo?: number } } | undefined;
    const ref = request?.source === "chat" ? parseRef(request.act) : undefined;
    const origin = ref?.kind === "A" ? gate.row(ref.id) : undefined;
    if (!origin || origin.action !== "job_code" || origin.state !== "done" || now >= origin.created_at + liveFor) return undefined;
    if (request?.from.todo && store.get("select state from todos where id=?", request.from.todo)?.state !== "open") return undefined;
    const cause = JSON.parse(origin.cause) as Cause;
    if (!cause.byOwner || cause.from !== "owner" || cause.mails.length !== 1 || origin.asked !== "yes") return undefined;
    const mail = store.get<Mail>("select * from inbox where id=?", cause.mails[0]);
    if (!mail?.owner_device || mail.who !== "owner" || !this.trusted(mail.owner_device) || stop.test(mail.body)) return undefined;
    const destination = `${profile.remoteName}/${profile.ref.replace(/^refs\/heads\//, "")}`;
    if (!/(?:修好|验收通过|验过)(?:后)?(?:就|直接)推/.test(mail.body) ||
      !/(?:不用|不必|无需)(?:再)?(?:问我|确认|等我)/.test(mail.body) ||
      !names(mail.body, destination) || !(names(mail.body, source.repository.root) || names(mail.body, source.cwd))) return undefined;
    const later = store.all<{ body: string; todo: number | null }>("select body,todo from inbox where id>? and who='owner'", mail.id);
    if (later.some(one => stop.test(one.body) && (!one.todo || one.todo === source.todoId))) return undefined;
    const device = { id: mail.owner_device, name: mail.channel };
    return { originId: origin.id, mailId: mail.id, words: mail.body, device, until: origin.created_at + liveFor, cause,
      key: subjectVersion([origin.id, mail.id, mail.owner_device, mail.body, source, profile]) };
  }
  reserve(approval: ConditionalGrant, source: EffectSource): boolean {
    return this.core.store.run("insert or ignore into delivery_conditional_push values (?,?,?,?,?,null,?)",
      approval.originId, source.deliveryId, source.rev, approval.mailId, approval.key, this.core.clock.now()) === 1;
  }
  link(approval: ConditionalGrant, source: EffectSource, profile: ReleaseProfile, effectId: string) {
    const { store, clock, journal } = this.core, now = clock.now();
    if (!this.valid(source, profile, approval.originId) || !store.run("update delivery_conditional_push set effect_id=? where origin=? and effect_id is null", effectId, approval.originId)) {
      throw new Refused("原话、交付版本或配对已经变了");
    }
    const args = { effectId, version: 1 };
    const id = store.insert("grants", { kind: "once", action: "delivery_effect", args: JSON.stringify(args), print: printOf("delivery_effect", args),
      cause: JSON.stringify({ ...approval.cause, approved: true, approvedDevice: approval.device.id, deviceId: approval.device.id, hand: approval.device.name }),
      todo: source.todoId, note: "按已经核实的本人原话，当前版本验收通过后只推这一次",
      spec: "{}", state: "counting", asked: "yes", latest_at: Math.min(approval.until, now + 30 * MINUTE), created_at: now, updated_at: now });
    journal.add("did", { action: id, turn: approval.cause.turn, text: `A${id} 引用 A${approval.originId} 的这一次推送许可` });
    return id;
  }
  valid(source: EffectSource, profile: ReleaseProfile, origin: number, effectId?: string) {
    const right = this.eligible(source, profile);
    const row = this.core.store.get<{ binding: string; effect_id: string | null }>(
      "select binding,effect_id from delivery_conditional_push where origin=? and delivery_id=? and rev=?", origin, source.deliveryId, source.rev);
    return !!right && right.originId === origin && row?.binding === right.key && (!effectId || row.effect_id === effectId);
  }
}
