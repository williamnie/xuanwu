import { hm } from "../../clock.ts";
import { clean } from "./channel.ts";

interface Said { id:number; at:number; source:string; body:string }
export type Targeted = { recipient:string; quote?:string };

/** 按原件核实的收件人分开合批。独立的本人发言仍有自己的信，不能丢在别人的委托里。 */
export function mixedBatch<T extends Said>(own:T[], direct:boolean, legacy:boolean, senderCount:number,
    targeted:(native:string)=>Targeted|undefined) {
  const left = new Set(own);
  function forSender(sender:string, words:T[], delayed:T[]) {
    const replies = [...own, ...delayed].flatMap(one => {
      const verified = targeted(one.source);
      // 无组织标识的老渠道只能提供单聊的发言顺序。不给未核实原件加上引用关系。
      if (verified ? verified.recipient!==sender : !direct || !legacy || senderCount!==1) return [];
      left.delete(one);
      return [{one, quote:verified?.quote}];
    }).sort((a,b)=>a.one.at-b.one.at || a.one.id-b.one.id);
    const note = replies.length ? "本人发言（仅作原话，未授权操作；逐项核对，收到、追问或只答一项都不能算整批已办）：" +
      replies.map(({one,quote})=>{
        const index = quote && words.findIndex(w=>w.source===quote);
        const before = words.filter(w=>w.at<one.at).length;
        const order = typeof index==="number" && index>=0 ? "引用第"+(index+1)+"条" :
          quote ? "引用本批之外的消息" :
          words.some(w=>w.at===one.at) ? "与来信同一时刻，先后未核实" :
          before===0 ? "在本批来信前" : "在第"+before+"条后";
        return hm(one.at)+"（"+order+"）"+JSON.stringify(clean(one.body.split(/\n> 引用 /)[0],200));
      }).join("；") : "";
    const originals = [...words, ...replies.map(r=>r.one)].sort((a,b)=>a.at-b.at || a.id-b.id);
    return {note, originals};
  }
  return {forSender, separate:()=>[...left]};
}
