import { expect, test } from "bun:test";
import { useTestDatabase } from "../../testing/harness.ts";
import { recordAgentSessionReport, unseenAgentSessionCards, readAgentSession, agentSessionPromptTitle } from "../../app/externalAgentSessions.ts";
import { pushMessage } from "../../app/fcm.ts";
import { SessionContinuations } from "../../app/sessionContinuations.ts";
import { EventBus } from "../../events/bus.ts";
import { createRouter } from "../router.ts";
import { createRequestHandler } from "../server.ts";
import { registerAgentSessionRoutes } from "./agentSessionApi.ts";
import { createDeviceToken } from "./deviceTokens.ts";
import { registerCommandCenterRoutes } from "../work/commandCenterApi.ts";

const database = useTestDatabase("desktop-agent-session-");
const now = new Date("2026-11-08T10:00:00Z");
async function fixture() {
  const db=await database(),bus=new EventBus(),router=createRouter();
  const hook=createDeviceToken(db,"hook","agent_report",`session-hook:local:${crypto.randomUUID()}`), phone=createDeviceToken(db,"phone");
  let sends=0;
  const continuations=new SessionContinuations({database:db,bus,local:{inspect:async()=>({can_reply:true,delivery:"resume"}),send:async input=>{sends++;return{message_id:input.message_id,status:"completed",text:"已完成"};}}});
  registerAgentSessionRoutes(router,db,bus,()=>now,continuations);
  registerCommandCenterRoutes(router,{database:db},{now:()=>now,inboxReaders:{attention:()=>[]}});
  const handle=createRequestHandler(router,"admin",{database:db});
  const call=(path:string,token="admin",body?:unknown,headers={})=>handle(new Request(`http://test${path}`,{method:body===undefined?"GET":"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json",...headers},body:body===undefined?undefined:JSON.stringify(body)}));
  const turn=(id:string,prompt:string,reply:string,minute:number)=>{
    recordAgentSessionReport(db,hook.device.id,{agent:"codex",session_id:id,event:"prompt",cwd:"/home/test/project",machine:"test-node",text:prompt,at:`2026-11-08T09:${minute}:00Z`},now);
    recordAgentSessionReport(db,hook.device.id,{agent:"codex",session_id:id,event:"stop",text:reply,at:`2026-11-08T09:${minute}:30Z`},now);
  };
  return{db,call,turn,phone,hook,sends:()=>sends};
}

test("web home sessions and App waiting cards share titles, membership and seen state, outside the decision inbox",async()=>{
  const f=await fixture();
  f.turn("question","修复会话卡","全部完成。\n\n需要我继续部署吗？",50);
  f.turn("done","整理文档","全部完成。",51);
  f.turn("question","[ocs wake] agent mentioned you\n执行工具任务","需要我继续吗？",52);
  const app=unseenAgentSessionCards(f.db,now).filter(item=>item.card.kind==="decide");
  expect(await(await f.call("/api/command-center/inbox")).json()).toMatchObject({total:0,items:[],complete:true});
  const body=await(await f.call("/api/agent-sessions")).json() as any;
  expect(body.sessions).toEqual([app[0]!.card]);
  expect(body.sessions[0]).toMatchObject({headline:"修复会话卡",body:"需要我继续吗？",source:"project · test-node"});
  expect(readAgentSession(f.db,"codex:question")?.title).toBe("修复会话卡");
  expect(JSON.stringify(body)).not.toContain("ocs wake");
  expect(pushMessage("fixture-token",app[0]!.card.id,1,"session:question",undefined,{agent:"codex",project:"project",headline:agentSessionPromptTitle(f.db,"codex:question"),question:true}).message.notification.body).toBe("修复会话卡 — 在问你");
  expect((await f.call("/api/agent-sessions/codex%3Aquestion/seen","admin",{expected_updated_at:"old"})).status).toBe(409);
  const seen=await f.call("/api/agent-sessions/codex%3Aquestion/seen","admin",{expected_updated_at:app[0]!.card.updated_at});
  expect(seen.status).toBe(200);
  expect(unseenAgentSessionCards(f.db,now).some(item=>item.key==="codex:question")).toBe(false);
  expect(await(await f.call("/api/agent-sessions")).json()).toEqual({sessions:[]});
  expect((await f.call("/api/agent-sessions",f.phone.token)).status).toBe(403);
});

test("a native rename updates both titles, ignores stale names, and stays out of pushes", async () => {
  const f = await fixture();
  const stop = (minute: number, title?: string) => recordAgentSessionReport(f.db, f.hook.device.id, {
    agent: "codex", session_id: "renamed", event: "stop", text: "回复里的结论",
    at: `2026-11-08T09:${minute}:00Z`, session_title: title,
  }, now);
  const readTitle = () => readAgentSession(f.db, "codex:renamed")?.title;
  stop(50);
  expect(readTitle()).toBe("codex 会话");
  stop(51, "原名");
  stop(53, "新会话名");
  stop(52, "过期名称");
  stop(54);
  expect(readTitle()).toBe("新会话名");
  expect(unseenAgentSessionCards(f.db, now)[0]?.card).toMatchObject({ headline: "新会话名", body: "回复里的结论" });
  expect(agentSessionPromptTitle(f.db, "codex:renamed")).toBe("codex 跑完了");
});

test("desktop routes use the same continuation/idempotency and never broaden paired/report scopes",async()=>{
  const f=await fixture();f.turn("reply","继续测试","全部完成。",50);
  const path="/api/agent-sessions/codex%3Areply",message={text:"只发一次",client_message_id:"desktop-message-1"};
  for(const token of [f.phone.token,f.hook.token]) {
    expect((await f.call(path,token)).status).toBe(403);
    expect((await f.call(`${path}/messages`,token,message)).status).toBe(403);
    expect((await f.call(`${path}/seen`,token,{})).status).toBe(403);
  }
  expect((await f.call(path,"not-admin")).status).toBe(401);
  expect((await f.call(`${path}/messages`,"admin",message,{"x-xuanwu-managed-execution":"1"})).status).toBe(403);
  expect((await f.call(`${path}/messages`,"admin",{...message,cwd:"/etc"})).status).toBe(400);
  expect((await f.call("/api/app/agent-sessions/codex%3Areply/messages","admin",message)).status).toBe(403);
  const sent=await(await f.call(`${path}/messages`,"admin",message)).json() as any;
  expect((await(await f.call(`${path}/messages`,"admin",message)).json() as any).message_id).toBe(sent.message_id);
  expect(f.sends()).toBe(1);
  const detail=await(await f.call(path)).json() as any;
  expect(detail.turns.at(-1)).toMatchObject({user:"只发一次",assistant:"已完成",message_id:sent.message_id});
  expect(detail.messages).toHaveLength(1);
  expect(detail.continuation.can_reply).toBe(true);
});

test("nested session cwd uses the closest registered project on its reporting node", async () => {
  const { db } = await fixture();
  const node = "node_first";
  const device = createDeviceToken(db, "remote", "agent_report", `session-hook:${node}:${crypto.randomUUID()}`);
  for (const [id, name, cwd] of [
    ["parent", "remote parent", "node://node_first:/repo"],
    ["project", "xuanwu", "node://node_first:/repo/xuanwu"],
    ["local", "local same path", "/repo/xuanwu/backend-ts"],
    ["other", "other node", "node://node_other:/repo/xuanwu/backend-ts"],
  ] as const) {
    db.sqlite.run("insert into projects(id,name,cwd,created_at,updated_at) values(?,?,?, ?,?)", [id,name,cwd,now.toISOString(),now.toISOString()]);
  }
  for (const [id, cwd, expected] of [
    ["nested", "/repo/xuanwu/backend-ts", "xuanwu"],
    ["neighbor", "/repo/xuanwu-copy/backend-ts", "remote parent"],
    ["unregistered", "/unregistered/backend-ts", "backend-ts"],
  ] as const) {
    recordAgentSessionReport(db, device.device.id, { agent: "claude", event: "stop", session_id: id, cwd, at: "2026-11-08T09:00:00Z" }, now);
    expect(readAgentSession(db, `claude:${id}`)?.project).toBe(expected);
    const card = unseenAgentSessionCards(db, now).find(item => item.key === `claude:${id}`)!.card;
    expect(card.facts).toContainEqual({key: "project", label: "项目", value: expected});
    expect(card.source).toBe(expected);
  }
});

test("web 'my sessions' lists every recent session like the App, not only the ones asking", async () => {
  const f = await fixture();
  f.turn("question", "修复会话卡", "全部完成。\n\n需要我继续部署吗？", 50);
  f.turn("done", "整理文档", "全部完成。", 51);
  const body = await (await f.call("/api/agent-sessions/recent")).json() as { contract: string; sessions: Array<Record<string, unknown>> };
  expect(body.contract).toBe("app.agent_session_list.v1");
  expect(body.sessions.map(session => session.id).sort()).toEqual(["codex:done", "codex:question"]);
  expect(body.sessions.find(session => session.id === "codex:question")).toMatchObject({ title: "修复会话卡", asking: true, open: true });
  expect(body.sessions.find(session => session.id === "codex:done")).toMatchObject({ title: "整理文档", asking: false });
  // The literal route must not be swallowed by /api/agent-sessions/:id, and stays desktop-only.
  expect((await f.call("/api/agent-sessions/recent", f.phone.token)).status).toBe(403);
});
