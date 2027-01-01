import { test, expect } from "bun:test";
import { fauxAssistantMessage as say } from "@earendil-works/pi-ai";
import { fauxBrain } from "../exam/faux.ts";
import { modelSorter } from "./sorter.ts";

const letter = { id: 1, text:"同事单聊", body:"测试那项有了，开发的帮我加一下", before:[], originals:[
  {id:31,origin:"other" as const,body:"开发的帮我加一下",addressed:true},
  {id:32,origin:"owner" as const,body:"我看看",addressed:false},
  {id:33,origin:"other" as const,body:"说给同事的",addressed:false}] };
const desk = {care:"",cards:[],doing:[],now:0};
test("同批委托只能选当前的来信原件，明确委托不静默，区分本人承诺与群里其他人", async()=>{
  let seen="";
  const f=await fauxBrain([ctx=>{seen=JSON.stringify(ctx.messages);return say(JSON.stringify([
    {id:1,to:"keep",work:[31,31,32,33,99,"31"]},{id:2,to:"wake",work:[31]}]));}]);
  const result=await modelSorter(f.brain)([letter],desk,new AbortController().signal);
  expect(seen).toContain("本人发言");
  expect(seen).toContain("E31");
  expect(result.size).toBe(1);
  expect(result.get(1)).toMatchObject({to:"wake",work:[31]});
});
test("非原件号、错信号和缺项不能生成工作依据，兼容旧分拣回执",async()=>{
  const f=await fauxBrain([say(JSON.stringify([{id:1,to:"report",work:[32,33,"31"]}])),say(JSON.stringify([{id:1,to:"keep"}]))]);
  const sort=modelSorter(f.brain);
  for(const want of ["report","keep"] as const) {
    // 单方旧信仍然不需要 answered；未证明覆盖的混批由下列独立用例检查。
    const single = {...letter, originals:letter.originals.filter(r=>r.origin==="other")};
    const row=(await sort([single],desk,new AbortController().signal)).get(1);
    expect(row?.to).toBe(want);
    expect(row?.work?.length ?? 0).toBe(0);
  }
});

test("主人许诺通知第三人，不能因接手就静默，更不能翻成工程派单",async()=>{
  const f=await fauxBrain([say(JSON.stringify([{id:1,to:"keep",promise:[32],work:[32]}])),
    say(JSON.stringify([{id:1,to:"keep",promise:[31,33,98]}]))]);
  const sort=modelSorter(f.brain);
  for(const want of ["wake","keep"] as const) {
    const item=(await sort([{...letter,body:"我会转告其他同事",originals:letter.originals.filter(o=>o.origin==="owner").map(o=>o.id===32?{...o,body:"我会转告其他同事"}:o)}],desk,new AbortController().signal)).get(1);
    expect(item?.to).toBe(want);
    expect(item?.work?.length??0).toBe(0);
  }
});

test("混批只回答部分、先答后问、引用错对象或有条件下一步，不能整体静默",async()=>{
  const pieces=[
    {id:71,origin:"other" as const,body:"表单按钮还要改吗？",addressed:true,at:1000},
    {id:72,origin:"owner" as const,body:"按钮改好了",addressed:false,replyTo:71,at:2000},
    {id:73,origin:"other" as const,body:"检索页面仍然失败，处理后再通知我",addressed:true,at:3000},
  ];
  const cases=[
    {answered:[[71,72]],quiet:[],want:"wake"},
    {answered:[[71,72],[73,72]],quiet:[],want:"wake"},
    {answered:[[71,72]],quiet:[73],want:"wake"},
    {answered:[[71,72]],quiet:[73],body:"辛苦了",want:"keep"},
    {answered:[[71,72]],quiet:[],body:"谢谢",want:"wake"},
  ] as const;
  for(const c of cases){
    const f=await fauxBrain([say(JSON.stringify([{id:1,to:"keep",answered:c.answered,quiet:c.quiet}]))]);
    const originals=pieces.map(r=>r.id===73 && "body" in c?{...r,body:c.body}:r);
    const r=await modelSorter(f.brain)([{...letter,originals}],desk,new AbortController().signal);
    expect(r.get(1)?.to).toBe(c.want);
  }
});
test("本人仍在询问信息、条件尚未满足、超限原件都要继续核对",async()=>{
  for(const [question,response] of [["能给这个账号开一下吗","具体账号是哪个？"],["先切过去，测完等我通知再切回来","好了"],["请核对清单","收到"]]){
    const f=await fauxBrain([say('[{"id":1,"to":"keep","answered":[[1,2]]}]')]);
    const originals=[{id:1,origin:"other" as const,body:question,addressed:true,at:10},{id:2,origin:"owner" as const,body:response,addressed:false,at:11,replyTo:1}];
    const result=await modelSorter(f.brain)([{...letter,originals}],desk,new AbortController().signal);
    expect(result.get(1)?.to).toBe("wake");
  }
});
