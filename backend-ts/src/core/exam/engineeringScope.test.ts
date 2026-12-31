import { test, expect, afterEach } from "bun:test";
import { bench, type Bench } from "./bench.ts";
import { buildTools } from "../tools.ts";

let b: Bench;
afterEach(()=>b?.dispose());
async function call(args: Record<string,unknown>) {
  const tool=buildTools(b.core).find(t=>t.name==="job_code")!;
  const result=await tool.execute(crypto.randomUUID(),args as never,undefined,undefined,undefined as never);
  return (result.content[0] as {text:string}).text;
}
async function blocked(task:string,todo?:string) {
  const before=b.core.store.all("select * from grants");
  const out=await call({task,...(todo?{todo}:{})});
  expect(out).toContain("没做");
  expect(out).toContain("权限申请");
  expect(b.core.store.all("select * from grants")).toEqual(before);
  expect(b.core.store.all("select id from jobs")).toHaveLength(0);
}
for (const words of [
  "帮我开测试环境的访问权限","给新来的同事开一下 DEV 的登录权限","给这个账号授权访问测试环境",
  "把小陈加到项目管理员","把这位同事添加为 Firebase 项目管理员","给同事加管理员权限",
  "邀请用户加入项目并设为管理员","grant staging access to user first@example.invalid",
  "Make Alice a project admin","修复登录权限弹窗，并给我开通访问权限",
  "修复授权问题后给小陈开通测试权限","请把这个账户设为项目管理员，以便检查配置",
]) test("外部身份授权不能伪装成工程任务 "+words,async()=>{
  b=await bench();
  await b.turn("other",words);
  await blocked(words);
  expect(b.core.store.all("select id from todos")).toHaveLength(0);
});

for (const words of [
  "新增登录权限相关功能","开发一个项目管理员管理页面","修复访问权限弹窗",
  "修复无法给项目成员添加管理员权限的 bug","检查当前测试环境访问权限",
  "查询如何给小陈开通测试环境访问权限","新增开通测试环境访问权限的入口",
  "给登录逻辑增加管理员权限检查","梳理怎样把账号添加为项目管理员",
  "新增项目管理员权限校验","给管理员增加导出功能","管理员帮忙合并发布到测试环境",
  "开发登录权限模块","开发访问权限管理","开发项目管理员角色","修复新增项目管理员时的崩溃",
  "修复在测试环境中开通访问权限时报错","增加权限管理菜单","增加管理员筛选项",
  "在权限申请中增加项目管理员审批","只读查看管理员是否已经有权限","为客户端添加访问权限提示",
  "给登录用户开发申请权限页面","fix grant admin access button","how to grant staging access to user",
]) test("正常开发与读操作仍按工程流程核对 "+words,async()=>{
  b=await bench();
  await b.turn("other",words);
  expect(await call({task:words})).not.toContain("没做");
  expect(b.core.gate.open().map(g=>g.action)).toEqual(["job_code"]);
});

test("权限申请后补充使用场景，没有资格调用旧工程授权",async()=>{
  b=await bench();
  const owner=await b.turn("owner","以后测试组提小问题可以直接修");
  b.core.gate.draftGrant({who:["张三"],action:"job_code",args:{task:"*"},times:5,period:"day",until:"2027-06-30",why:"小问题直接修"},owner);
  expect(b.core.gate.approve(1)).toBe(true);
  await b.turn("other","麻烦开一下测试权限");
  await b.turn("other","我要进测试环境录屏");
  await blocked("开通测试环境访问权限以便录屏");
  expect(b.core.gate.row(1)?.state).toBe("on");
});

test("关联原申请的复查回合不能把同一身份请求改写成普通代码工作",async()=>{
  b=await bench();
  const t=await b.turn("other","请给我开通客户端测试访问权限");
  const id=b.core.todos.save(undefined,{title:"处理访问申请",want:"开通用户访问权限",next:"wait_for",next_step:"核实项目"},t).id;
  await b.turn("self","回看原任务",{todo:id});
  await blocked("按原要求执行", "T"+id);
  await blocked("给该账号开通权限", "T"+id);
});

test("主人明确交代，保留原工程关口选择",async()=>{
  b=await bench();
  await b.turn("owner","给这个账号开通测试访问权限");
  expect(await call({task:"给这个账号开通测试访问权限"})).not.toContain("权限申请");
  expect(b.core.store.all("select id from grants")).toHaveLength(1);
});

test("同批中既有真实权限申请又有独立开发，不能误杀单独的修复任务",async()=>{
  b=await bench();
  await b.turn("other","请给我开通测试权限。顺便帮忙修复登录弹窗。");
  expect(await call({task:"修复登录弹窗"})).not.toContain("没做");
  expect(b.core.gate.open().map(g=>g.action)).toEqual(["job_code"]);
});
