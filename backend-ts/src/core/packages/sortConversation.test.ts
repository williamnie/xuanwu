import {test,expect} from "bun:test";
import {bench} from "../exam/bench.ts";
import type {Mail} from "../inbox.ts";
import type {Unsorted} from "../sort.ts";
import {recordFacts} from "../matters/store.ts";
import type {ChatFact} from "../matters/contracts.ts";
import {evidence} from "../matters/sources.ts";

test("合批保留谁先说、本人引用了哪一条，前文隔离同名和失权原件",async()=>{
  const texts=new Map<string,string>(), seen:Unsorted[]=[];
  const b=await bench({sorter:async letters=>{seen.push(...letters);return new Map(letters.map(x=>[x.id,{to:"keep",why:"核对"}]))}});
  try{
    const {core}=b;
    core.plug({id:"paper",actions:[],matterAudience:()=>"addressed",matterText:(_,a,n)=>texts.get(a+n)});
    const at=b.clock.now();
    const fact=(n:string,body:string,origin:"other"|"owner"="other",actor="a",accountKey="me",chatKey="g"):ChatFact=>{
      texts.set(accountKey+n,body);
      return {v:1,source:"paper",nativeId:n,kind:"chat",accountKey,actorKey:origin==="other"?actor:accountKey,
        recipientKey:origin==="other"?accountKey:actor,chatKey,revision:"1",origin,text:body,direction:origin==="other"?"incoming":"outgoing",
        ref:"r"+n,occurredAt:at+Number(n)*100,receivedAt:at};
    };
    const deliver=async (items:ChatFact[])=>{
      const first=items[0];recordFacts(core.store,items);
      core.deliver({who:first.origin==="owner"?"feed":"other",spoken:first.origin==="owner",
        name:"甲",channel:"项目群",sender:first.origin==="owner"?undefined:"paper:"+first.actorKey,
        body:first.text,sourceRefs:items.map(f=>evidence(f))});
      await core.sorting.idle();return seen.at(-1)!.id;
    };
    await deliver([fact("1","甲的原问题")]);
    await deliver([fact("2","乙的其他事","other","b")]);
    await deliver([fact("3","主人的另一条私聊","owner","b")]);
    await deliver([fact("4","同名另一个组织","other","a","other")]);
    await deliver([fact("5","甲已撤回的私聊")]);texts.delete("me5");
    const q=fact("6","请查按钮"),z=fact("7","还要查重放"),r=fact("8","按钮已经确认","owner");
    r.replyTo=evidence(q);
    const id=await deliver([q,z,r]), last=seen.at(-1)!;
    for (const data of [last.before,core.sorting.skipped(core.store.get<Mail>("select * from inbox where id=?",id)!)]) {
      expect(data.join()).toContain("甲的原问题");
      expect(data.join()).not.toMatch(/乙的|另一条|另一个组织|已撤回/);
    }
    expect(last.originals?.map(x=>x.at)).toEqual([q.occurredAt,z.occurredAt,r.occurredAt]);
    expect(last.originals?.[2].replyTo).toBe(last.originals?.[0].id);
  }finally{b.dispose()}
});
