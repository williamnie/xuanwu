import { expect, test } from "bun:test";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FcmClient, pushMessage } from "./fcm.ts";

test("FCM payload whitelist contains only generic notification and identifiers", () => {
  const payload = pushMessage("fake-token", "inbox:42", 2, "opaque-hash");
  expect(Object.keys(payload.message).sort()).toEqual(["android", "data", "notification", "token"]);
  expect(payload.message.notification).toEqual({ title: "玄武", body: "有 2 件等你" });
  expect(payload.message.data).toEqual({ card_id: "inbox:42", count: "2" });
  expect(payload.message.android).toEqual({ priority: "high", collapse_key: "opaque-hash", notification: {channel_id: "decide", tag: "opaque-hash"} });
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
