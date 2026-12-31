import {expect,test} from "bun:test";
import {bench} from "./bench.ts";
import {buildTools} from "../tools.ts";

test("同信两次派工文案相同，审批仍各归自己的 T；同 T 重提只一份",async()=>{
  const b=await bench();
  try{
    await b.turn("other","发布甲和乙，各自确认");
    const job=buildTools(b.core).find(t=>t.name==="job_code")!;
    const send=async(id:number)=>job.execute(crypto.randomUUID(),{task:"发布",todo:"T"+id},undefined,undefined,undefined as never);
    const a=b.todo(false,"甲"),c=b.todo(false,"乙");
    await send(a);await send(c);await send(a);
    const cards=b.core.gate.open();
    expect(cards.map(x=>x.todo).sort()).toEqual([a,c]);
    const [one,two]=[a,c].map(id=>cards.find(x=>x.todo===id)!);
    expect(b.core.gate.preview(one)).not.toEqual(b.core.gate.preview(two));
    expect(b.core.gate.approve(one.id)).toBe(true);
    await b.settle();
    expect(b.core.gate.row(two.id).state).toBe("card");
    expect(b.core.store.all("select todo from jobs")).toEqual([{todo:a}]);
  }finally{b.dispose();}
});

test("另一待办不能借用上一个条件动作的批准，也不能把它覆盖",async()=>{
  const b=await bench();
  try{
    const t=await b.turn("other","等核准");
    const a=b.todo(false),c=b.todo(false), args={task:"核对发布改动"};
    await b.core.gate.act("job_code",args,t,{todo:a,condition:"等发布人确认"});
    expect(b.core.gate.approve(1)).toBe(true);
    const next=await b.turn("other","另一个也核对");
    await b.core.gate.act("job_code",args,next,{todo:c});
    await b.settle();
    expect(b.core.gate.row(1).state).toBe("waiting");
    expect(b.core.gate.row(2).state).toBe("card");
    expect(b.world.jobs.size).toBe(0);
  }finally{b.dispose();}
});
