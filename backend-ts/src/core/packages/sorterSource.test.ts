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
    const row=(await sort([letter],desk,new AbortController().signal)).get(1);
    expect(row?.to).toBe(want);
    expect(row?.work?.length ?? 0).toBe(0);
  }
});

test("主人许诺通知第三人，不能因接手就静默，更不能翻成工程派单",async()=>{
  const f=await fauxBrain([say(JSON.stringify([{id:1,to:"keep",promise:[32],work:[32]}])),
    say(JSON.stringify([{id:1,to:"keep",promise:[31,33,98]}]))]);
  const sort=modelSorter(f.brain);
  for(const want of ["wake","keep"] as const) {
    const item=(await sort([{...letter,body:"我会转告其他同事",originals:letter.originals.map(o=>o.id===32?{...o,body:"我会转告其他同事"}:o)}],desk,new AbortController().signal)).get(1);
    expect(item?.to).toBe(want);
    expect(item?.work?.length??0).toBe(0);
  }
});
