import { type AgentSession, createToolSearchExtension, type ExtensionFactory, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Refused, type Turn } from "../turn.ts";
import { toolSize } from "./budget.ts";

/**
 * 把工具交给一段对话。做完每一步对一遍：刚接上的下一步就用得上，没了的收走；太多没摆出来的，配上一个搜工具的工具。
 * 开好对话以后要调一次 settle，接着旧对话时以现在有的为准。
 */
export function handing(build: () => ToolDefinition[]): { noTools: "builtin"; live: ExtensionFactory; begin(session: AgentSession, turn: Turn): void; settle(session: AgentSession): void } {
  const given = new Map<string, { tool: ToolDefinition; shape: string }>();
  let searching = false;
  // 只调整模型看见的目录。实际调用仍过本轮的来源、权限与版本检查。
  const resident = new Set(["stop", "guide_job", "check_action", "save_todo", "look_history",
    "check_issue_reports", "update_matter", "use_skill"]);
  const extra = (turn: Turn) => {
    const owner = turn.from === "owner";
    const text = turn.mails.map(mail => mail.body).join("\n");
    const choose = new Set<string>();
    if (owner && /mcp|接上|断开/i.test(text)) ["mcp_add", "mcp_remove", "mcp_grade"].forEach(name => choose.add(name));
    if (owner && /权限|授权|允许|禁止|不许/.test(text)) ["draft_grant", "forbid", "resume"].forEach(name => choose.add(name));
    if (owner && /记|忘|技能/.test(text)) ["remember", "forget", "save_skill"].forEach(name => choose.add(name));
    if (owner && /来信|客户|告诉我|叫我/.test(text)) ["set_care", "look_letters"].forEach(name => choose.add(name));
    if (owner && /盯|跟进|监控|每隔/.test(text)) choose.add("watch_followup");
    const result = turn.from === "result" || turn.from === "self";
    const names = result ? ["decide_code_review", "record_delivery_check", "job_research", "look_code", "schedule_review", "draft_reply", "deploy_production", "send_message"]
      : turn.from === "other" ? ["read_file", "write_file", "draft_reply", "job_research", "job_code", "ask_owner", "deploy_production"]
      : ["job_code", "find_files", "read_file", "write_file", "send_message", "deploy_production", "job_research", "set_alarm", "mail", "run_command", "release_action", "recheck_issue_review"];
    return [...new Set([...(owner ? ["job_research", "set_alarm"] : ["tell_owner"]), ...choose, ...names])];
  };
  const catalogue = () => {
    const tools = build();
    if (toolSize(tools.filter(t => !t.exposure)) <= 4_850) return tools;
    // 先留常用入口。少量新接上的 MCP 允许同轮试用，不能占掉停止、查状态等工具的位置。
    let left = 4_850;
    const keep = new Set<string>();
    const offer = (t: ToolDefinition) => {
      const cost = toolSize([t]);
      if (cost <= left) { keep.add(t.name); left -= cost; }
    };
    for (const t of tools) if (!t.exposure && resident.has(t.name)) offer(t);
    for (const t of tools) if (!t.exposure && t.name.startsWith("mcp__")) offer(t);
    return tools.map(t => t.exposure || keep.has(t.name) ? t : { ...t, exposure: "deferred" as const });
  };
  const shown = (active: string[]) => [...new Set([...active.filter(name => !given.has(name) || given.get(name)!.tool.exposure !== "hidden"), ...[...given.values()].filter(one => !one.tool.exposure).map(one => one.tool.name), ...(searching ? ["tool_search"] : [])])];
  return {
    noTools: "builtin",
    live: pi => {
      const give = (tool: ToolDefinition) => {
        const shape = JSON.stringify([tool.description, tool.parameters, tool.exposure]);
        const previous = given.get(tool.name);
        given.set(tool.name, { tool, shape });
        if (previous?.shape === shape) return false;
        pi.registerTool({ ...tool, execute(...args) {
          const active = given.get(tool.name);
          if (!active || active.shape !== shape || active.tool.exposure === "hidden") throw new Refused("工具已变化，请重新查找");
          return active.tool.execute(...args);
        } });
        return true;
      };
      const sync = () => {
        const now = catalogue(), names = new Set(now.map(tool => tool.name));
        if (!searching && now.some(tool => tool.exposure === "deferred")) { searching = true; void createToolSearchExtension()(pi); }
        const gone = [...given.values()].filter(one => !names.has(one.tool.name)).map(one => give({ ...one.tool, exposure: "hidden" }));
        return [...now.map(give), ...gone].some(Boolean);
      };
      sync();
      pi.on("turn_end", () => { if (sync()) pi.setActiveTools(shown(pi.getActiveTools())); });
    },
    begin(session, turn) {
      let left = 4_850 - toolSize([...given.values()].filter(v => !v.tool.exposure).map(v => v.tool));
      const selected = extra(turn).filter(name => {
        const t = given.get(name)?.tool;
        if (t?.exposure !== "deferred" || toolSize([t]) > left) return false;
        left -= toolSize([t]); return true;
      });
      session.setActiveToolsByName(shown(selected));
    },
    settle: session => session.setActiveToolsByName(shown(session.getActiveToolNames())),
  };
}
