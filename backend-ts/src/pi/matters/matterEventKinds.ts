/** 几个模块都要认的事项事件名和判断。叶子模块，不引用别的代码：有的模块一加载就要用，放进会互相引用的文件里会加载失败。 */
export const MATTER_ENTRUSTED_EVENT = "entrusted";
export const REPLY_DRAFTED_EVENT = "reply_drafted";
export const DISPATCH_PROPOSED_EVENT = "dispatch_proposed";
export const MATTER_TAKE_ON_EVENT = "take_on";
export const MATTER_AMENDED_EVENT = "owner_amended";

/** 两条路一样算：在对话里说不用管了（owner_stopped），在事项页上点作废（owner_status=dropped）。以主人最后一次说的为准。 */
export const OWNER_STOPPED_SQL = `m.status='dropped' and (
  select case when s.kind='owner_status' then json_extract(s.payload_json,'$.status') else s.kind end from matter_events s
  where s.matter_id=m.id and s.kind in ('owner_stopped','owner_amended','owner_status') order by id desc limit 1
) in ('owner_stopped','dropped')`;
