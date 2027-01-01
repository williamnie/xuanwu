import {expect,test} from "bun:test";
import {fauxAssistantMessage as say,fauxToolCall as call} from "@earendil-works/pi-ai";
import {fauxBrain} from "../faux.ts";
import {freshRun} from "./fresh.ts";
import type {SourceEventLine} from "../../../pi/inbox/sourceEvent.ts";
const event=(n:number,body:string):SourceEventLine=>({type:"event",id:"event_"+n,text:body,chat:{key:"g",label:"小组",type:"group"},
  sender:{name:"甲",key:"p1"},thread_key:"",is_self:false,url:null,reply_target:{chat:"group",conversationId:"g"},truncated:false,
  occurred_at:new Date(Date.UTC(2026,11,30,10,n*5)).toISOString(),hints:{mentions_self:true,mention_keys:["me"]}});
test("无判读模式由真实分拣接口和主脑循环决定；第一轮看不到稍后发的撤销",async()=>{
  const first=event(1,"帮我核实样片"),second=event(2,"后来撤掉了");
  let sort="",main="";
  const helper=await fauxBrain([ctx=>{sort=JSON.stringify(ctx.messages);return say('[{"id":1,"to":"wake","work":[1]}]')},
    say('[{"id":2,"to":"keep"}]')],"helper-dry");
  const brain=await fauxBrain([ctx=>{main=JSON.stringify(ctx.messages);return say([call("update_matter",{sourceId:1,operation:"track",reason:"同事交代",goal:"核实样片"})],{stopReason:"toolUse"})},
    say([call("save_todo",{sourceId:1,title:"核对",want:"样片正确",next:"do_now",next_step:"检查"})],{stopReason:"toolUse"}),say("")],"main-dry");
  const r=await freshRun([first,second],{main:brain.brain,helper:helper.brain});
  for(const input of [sort,main]){expect(input).toContain("帮我核实样片");expect(input).not.toContain("后来撤掉了")}
  expect(r.routes.map(x=>x.to)).toEqual(["wake","keep"]);
  expect(r.tasks).toHaveLength(1);
  expect(r.external).toBe(0);
  expect(r.unfinished).toBe(0);
  expect(JSON.stringify(r)).not.toContain("样片");
});
test("不能把预判、答案、跳序或重复原件当作新消息",async()=>{
  const a=await fauxBrain(), b=await fauxBrain([],"sorter");
  for(const input of [[event(2,"后"),event(1,"前")],[event(1,"同"),event(1,"同")],[{...event(1,"甲"),actions:[]}]]){
    await expect(freshRun(input,{main:a.brain,helper:b.brain})).rejects.toThrow();
  }
});
