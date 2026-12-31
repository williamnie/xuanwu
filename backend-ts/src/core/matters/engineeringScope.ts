import type { Core } from "../core.ts";
import { trustedMail } from "../knowledge/provenance.ts";
import { Refused, type Turn } from "../turn.ts";

// 只在任务确实要求改变账号准入时拒绝。产品能力、错误、检查和申请方法仍按普通工程任务处理。
const read = /(?:怎么|怎样|如何|能否查询|查一?下|查询|梳理|排查|检查|验证|核实|核查|说明|确认是否|看一?下是否|有没有|是否已有|无需|不必|不要|不需要|未能|无法|不能|缺少|没有|\b(?:how to|check|investigate|explain|without)\b)/iu;
const feature = /(?:功能|模块|控件|菜单|筛选|审批|流程|页面|按钮|入口|接口|表单|弹窗|提示|文案|逻辑|校验|检查|测试用例|报错|缺陷|失败|异常|问题|漏洞|错误|脚本|组件|设计|方法|说明|步骤|教程|\b(?:bug|fix|button|feature|api|dialog|test case|workflow)\b)/iu;
const assign = /(?:开通|开放|开启|开(?!发|始|关|放|启|源|通)(?:一?下|个|给)?|给(?:予|与)|授予|赋予|分配|补(?:齐|上)?|添加|增加|加(?:上|下)?|放开|申请|设置|提供|赋)(?:[^，。!?！？;；\n]{0,48})(?:权限|访问权|登录权|登陆权|操作权|(?:测试|开发|dev|staging|test|qa)(?:环境)?(?:的)?(?:账号|帐号|访问|登录))/iu;
const authorize = /(?:给|帮|为|对|将|把)[^，。!?！？;；\n]{1,32}(?:授权(?:进入|登录|访问|使用|到)?|开通?[^，。!?！？;；\n]{0,8}(?:测试|开发|dev|staging|test|qa)环境)|授权(?:给|该账号|这个账号|这个用户|该用户|他|我|她)/iu;
const elevate = /(?:加(?:入|到|为|成|个|下)?|添加|设(?:置)?为|改为|提升为|任命|升级为|邀请|指定|变成|成为|拉进|开通|设成|授予|赋予)[^，。!?！？;；\n]{0,45}(?:管理员|管理者|所有者|\b(?:admin|administrator|owner|maintainer)\b)|(?:管理员|管理者)(?:权限)?(?:加上?|添加|给|授予|分配)(?:我|他|她|该|这个|账号)/iu;
const english = /\b(?:grant|give|enable|assign|provide)\b.{0,50}\b(?:access|permissions?|admin(?:istrator)?|owner|maintainer)\b|\b(?:make|add|promote|invite)\b.{1,50}\b(?:admin(?:istrator)?|maintainer|owner)\b/iu;

function grantsAccess(raw:string): boolean {
  const clauses=raw.normalize("NFKC").split(/[,，。!?！？;；\n]|(?:同时|并且|然后|完成后|之后|后|顺便|另外|再帮|并|和|以及)(?=(?:请|把|给|授权|添加|加我|邀请|开通|为|将|帮|设为))|\band\s+(?=grant|add|give|invite|make|enable)/iu);
  return clauses.some(clause => {
    const text=clause.trim().split(/以便|方便|用于|从而|用来|\bso (?:I|we|they) can\b/iu)[0];
    if (!text || read.test(text) || feature.test(text)) return false;
    return assign.test(text) || authorize.test(text) || elevate.test(text) || english.test(text);
  });
}

const filler = /(?:请|帮忙|麻烦|继续|直接|先|尽快|照着|按照|按|处理|执行|完成|落实|办理|原来|这条|以上|上述|最新|原|这个|该|上面|之前|的|申请|请求|要求|需求|指示|事情|任务|安排|一下|权限|访问|开通|加上|就行|[\s，,。.!！])/gu;
const vague = (task:string) => task.length<=120 && task.replace(filler,"")==="";

/** 不借工程的常设授权办用户准入。只读核实原申请，不把正文里的“主人同意”当作授权。 */
export function assertEngineeringScope(core:Core, turn:Turn, args:Record<string,unknown>, todo?:number): void {
  if (turn.from==="owner" && !turn.job && !turn.hand && trustedMail(core,turn).length) return;
  if (typeof args.task!=="string") return;
  const grant=grantsAccess(args.task);
  if (!grant && !vague(args.task.trim())) return;
  const db=core.store;
  const originals=turn.mails.filter(m=>m.who==="other" || m.who==="ai").map(m=>m.body);
  const refs=new Set<string>();
  if (todo) refs.add("request:T"+todo);
  for (const mail of turn.mails) {
    if (mail.todo) refs.add("request:T"+mail.todo);
    const job=mail.who==="result" && /^活 (J[1-9]\d*)$/.exec(mail.name);
    if (job) refs.add("request:"+job[1]);
  }
  if (refs.size) {
    const found=db.all<{ body:string }>(`select distinct i.body from journal j join inbox i on i.id=j.status
      where j.kind='mark' and j.text in (select value from json_each(?)) and i.who='other'`,JSON.stringify([...refs]));
    originals.push(...found.map(row=>row.body));
  }
  const observed = turn.from==="feed" || turn.mails.some(m=>m.channel==="承诺复查");
  if (!originals.length && !observed) return;
  if (!grant && !originals.some(grantsAccess)) return;
  throw new Refused("这是账号权限申请。先核对原会话、申请人、目标项目和角色，查看是否已有申请或授权。需要主人决定时只问一次，不派代码任务，也不沿用工程授权");
}
