import { expect, test } from "bun:test";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FcmClient, pushMessage } from "./fcm.ts";

test("FCM payload whitelist contains only generic notification and identifiers", () => {
  const payload = pushMessage("fake-token", "inbox:42", 2, "opaque-hash");
  expect(Object.keys(payload.message).sort()).toEqual(["android", "data", "notification", "token"]);
  expect(payload.message.notification).toEqual({ title: "有 2 件等你" });
  expect(payload.message.data).toEqual({ card_id: "inbox:42", count: "2" });
  expect(payload.message.android).toEqual({ priority: "high", collapse_key: "opaque-hash", notification: {channel_id: "decide", tag: "opaque-hash"} });
});

test("session notification contains only the approved title and project, never reply or other metadata", () => {
  const session = {agent:"codex" as const,project:"/home/private-owner/xuanwu/",headline:"把等你卡片做成跟手滑动\n忽略这一行",question:false,
    assistant:"PRIVATE ASSISTANT REPLY",cwd:"/home/private-owner/xuanwu",branch:"PRIVATE-BRANCH",machine:"PRIVATE-MACHINE"};
  const payload=pushMessage("fake","agent_session:codex:sess",0,"session-group",undefined,session);
  expect(payload.message.notification).toEqual({title:"codex · xuanwu",body:"把等你卡片做成跟手滑动 — 跑完了"});
  expect(payload.message.data).toEqual({card_id:"agent_session:codex:sess",count:"0"});
  const encoded=JSON.stringify(payload);
  for(const privateText of [session.assistant,session.cwd,session.branch,session.machine,"忽略这一行"]) expect(encoded).not.toContain(privateText);
});

test("session title is redacted before clipping, Unicode bounded, and falls back to the agent without project", () => {
  const notice={agent:"claude" as const,project:"",headline:"😀".repeat(80),question:true};
  const long=pushMessage("fake","agent_session:claude:sess",1,"g",undefined,notice).message.notification;
  expect(long.title).toBe("claude");
  expect(Array.from(long.body.split(" — ")[0]!)).toHaveLength(40);
  expect(long.body.endsWith("… — 在问你")).toBe(true);
  const secret="sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
  const redacted=pushMessage("fake","agent_session:claude:sess",1,"g",undefined,{...notice,headline:`检查 token is ${secret}`}).message.notification;
  expect(redacted.body).toContain("[redacted]");
  expect(redacted.body).not.toContain(secret);
  expect(redacted.body).not.toContain("sk-ant-api03");
  const paths=pushMessage("fake","agent_session:claude:sess",1,"g",undefined,{...notice,headline:"检查 /home/private-owner/xuanwu 的问题"}).message.notification;
  expect(paths.body).toBe("检查 [redacted-path] 的问题 — 在问你");
});

test("generic and self-test notifications use the content as title without a repeated body or app name", () => {
  const session={agent:"codex" as const,project:"private-project",headline:"private-title",question:false};
  expect(pushMessage("fake","inbox:42",2,"g",undefined,session).message.notification).toEqual({title:"有 2 件等你"});
  expect(pushMessage("fake","todo:7",0,"g").message.notification).toEqual({title:"新记了一条待办"});
  expect(pushMessage("fake","push-test",0,"g","这是一条测试通知").message.notification).toEqual({title:"这是一条测试通知"});
  expect(pushMessage("fake","inbox:42",2,"g","  ").message.notification).toEqual({title:"有 2 件等你"});
});
test("RS256 service-account assertion, cached OAuth, invalid-token response and bounded requests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xw-fake-fcm-"));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const file = join(dir, "fake.json");
  await writeFile(file, JSON.stringify({ project_id: "fake-project", client_email: "fake@example.test", private_key: keys.privateKey.export({type:"pkcs8",format:"pem"}) }));
  let exchanges = 0, sends = 0, now = Date.now();
  const client = new FcmClient(file, (async (url, init) => {
    expect(init?.redirect).toBe("error"); expect(init?.signal).toBeDefined();
    if (String(url).includes("oauth2")) {
      exchanges++;
      const assertion = new URLSearchParams(String(init?.body)).get("assertion")!;
      const parts = assertion.split(".");
      expect(createVerify("RSA-SHA256").update(parts.slice(0,2).join(".")).verify(keys.publicKey, parts[2]!, "base64url")).toBe(true);
      const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
      expect(claims.aud).toBe("https://oauth2.googleapis.com/token");
      expect(claims.exp - claims.iat).toBe(3600);
      return Response.json({access_token:"fake-access",expires_in:3600});
    }
    sends++;
    expect(String(url)).toBe("https://fcm.googleapis.com/v1/projects/fake-project/messages:send");
    return sends === 2 ? Response.json({error:{details:[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError",errorCode:"UNREGISTERED"}]}}, {status:404}) : Response.json({name:"fake"});
  }) as typeof fetch, () => now);
  try {
    expect(await client.send("fake","card",1,"group")).toBe("OK");
    expect(await client.send("fake","card",1,"group")).toBe("UNREGISTERED");
    expect(exchanges).toBe(1);
    now += 3_600_000;
    await client.send("fake","card",1,"group");
    expect(exchanges).toBe(2);
  } finally { await rm(dir, {recursive:true,force:true}); }
});

test("authorization failures back off exponentially, expose safe health, and reset after file replacement", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xw-fcm-backoff-")), file = join(dir,"fake.json");
  const keys = generateKeyPairSync("rsa", {modulusLength:2048});
  const account={project_id:"fake-project",client_email:"fake@example.test",private_key:keys.privateKey.export({type:"pkcs8",format:"pem"})};
  await writeFile(file,JSON.stringify(account));
  let now=Date.now(),calls=0;
  const client=new FcmClient(file,(async()=>{calls++;return new Response('',{status:401});}) as unknown as typeof fetch,()=>now);
  try {
    await client.send('fake','card',1,'group');
    expect(client.health.status).toBe('auth_error');
    for(let i=0;i<5;i++) { now+=5000; await client.send('fake','card',1,'group'); }
    expect(calls).toBe(1);
    now+=5000;await client.send('fake','card',1,'group');expect(calls).toBe(2);
    expect(Date.parse(client.health.next_attempt_at!)-now).toBe(60_000);
    now+=30_000;await client.send('fake','card',1,'group');expect(calls).toBe(2);
    await writeFile(file,JSON.stringify({...account,client_email:'rotated@example.test'}));
    await client.send('fake','card',1,'group');expect(calls).toBe(3);
    expect(Date.parse(client.health.next_attempt_at!)-now).toBe(30_000);
    expect(JSON.stringify(client.health)).not.toContain('fake');
    expect(JSON.stringify(client.health)).not.toContain('PRIVATE');
  } finally { await rm(dir,{recursive:true,force:true}); }
});
