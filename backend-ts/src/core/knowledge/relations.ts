import type { Core } from "../core.ts";
import { recordFacts } from "../matters/store.ts";
import { Refused, type Turn } from "../turn.ts";
import { trustedMail } from "./provenance.ts";
import { liveSource, recordRelation } from "./store.ts";

type Correction = "merged" | "may_affect" | "relates_to";
const words = { merged: "合并", may_affect: "可能影响", relates_to: "关联" };

/** 只接受主人点明两个原件的改口。编号来自检索，不能拿回复文本里的“授权”改关系。 */
export function correctRelation(core: Core, turn: Turn, from: number, to: number, relation: Correction, revoke: boolean) {
  if (!turn || turn.from !== "owner" || turn.void || turn.job || !Object.hasOwn(words, relation) ||
      !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from === to) throw new Refused("需要主人明确指出两件事");
  const db = core.store, mail = trustedMail(core, turn).at(-1);
  if (!mail || mail.state !== "taken" || core.loop.current !== turn) throw new Refused("请按主人当前这句话核对");
  const command = revoke ? relation === "merged" ? "(?:拆开|拆分|取消合并)" : "(?:解除|取消)" + words[relation] : words[relation];
  const pair = "E" + from + "\\s*(?:和|与|、)\\s*E" + to;
  const literal = new RegExp("^(?:请)?(?:把|将)?\\s*(?:" + command + "\\s*" + pair + "|" + pair + "\\s*" + command + ")[。！!]?$", "iu");
  if (!literal.test(mail.body.trim())) throw new Refused("请明确说要关联、合并或拆开哪两条原件，例如“合并 E1 和 E2”");
  return db.tx(() => {
    function unique(event: number) {
      const hits = db.all(`select e.matter_id,m.goal from matter_events e join source_events s on s.id=e.source_id
        join knowledge_sources k on k.source_id=s.id join matters m on m.id=e.matter_id
        where s.id=? and e.status!='superseded' and ${liveSource} and (s.kind='chat' or s.scope_rev=m.rev) limit 2`, event);
      if (hits.length !== 1) throw new Refused("原件不完整或同时属于几件事，请先核对");
      return { id: "matter:v1:" + Buffer.from(hits[0].matter_id).toString("hex"), goal: String(hits[0].goal) };
    }
    const left = unique(from), right = unique(to);
    if (left.id === right.id) throw new Refused("这两条本来就属于同一事项");
    const [basis] = recordFacts(db, [{
      v: 1, source: "owner-correction", accountKey: "local", actorKey: "owner", kind: "chat", chatKey: "owner",
      ref: "inbox:" + mail.id, nativeId: String(mail.id), revision: "1", occurredAt: mail.said_at, receivedAt: mail.received_at,
      origin: "owner", direction: "outgoing", recipientKey: null, text: mail.body,
    }], { matter: left, inboxIds: [mail.id] });
    recordRelation(db, { from: left.id, to: right.id, relation, revoke, basis });
    return `已${revoke ? "撤销" : "记录"} E${from} 与 E${to} 的关系。两边的承诺、执行记录和许可保持原样。`;
  });
}
