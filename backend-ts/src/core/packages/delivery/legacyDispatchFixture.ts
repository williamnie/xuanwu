import type { Core } from "../../core.ts";

/** 模拟升级前已签发的开工单。旧版没有“本轮就可交付”这一项，仍只允许修改，外发另批。 */
export function oldApprovals(core: Core) {
  core.store.sqlite.run(`create temp trigger prior_approval after insert on grants
    when new.action in ('job_code','move_issue') begin
      update grants set cause=json_remove(cause,'$.dispatch') where id=new.id;
    end`);
}
