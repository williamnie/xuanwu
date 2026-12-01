// 后端界面文案词表（键名 b.<文件路径>.<序号>），按目录分片。
import ZH_Agents from "./zh-CN/strings/agents.json" with { type: "json" };
import ZH_App from "./zh-CN/strings/app.json" with { type: "json" };
import ZH_Cli from "./zh-CN/strings/cli.json" with { type: "json" };
import ZH_Config from "./zh-CN/strings/config.json" with { type: "json" };
import ZH_Db from "./zh-CN/strings/db.json" with { type: "json" };
import ZH_Domain from "./zh-CN/strings/domain.json" with { type: "json" };
import ZH_Events from "./zh-CN/strings/events.json" with { type: "json" };
import ZH_Http from "./zh-CN/strings/http.json" with { type: "json" };
import ZH_Integrations from "./zh-CN/strings/integrations.json" with { type: "json" };
import ZH_Mcp from "./zh-CN/strings/mcp.json" with { type: "json" };
import ZH_Nodes from "./zh-CN/strings/nodes.json" with { type: "json" };
import ZH_Notifications from "./zh-CN/strings/notifications.json" with { type: "json" };
import ZH_Pi from "./zh-CN/strings/pi.json" with { type: "json" };
import ZH_Providers from "./zh-CN/strings/providers.json" with { type: "json" };
import ZH_Release from "./zh-CN/strings/release.json" with { type: "json" };
import ZH_Runner from "./zh-CN/strings/runner.json" with { type: "json" };
import ZH_Schedule from "./zh-CN/strings/schedule.json" with { type: "json" };
import ZH_Skills from "./zh-CN/strings/skills.json" with { type: "json" };
import ZH_Usage from "./zh-CN/strings/usage.json" with { type: "json" };
import ZH_Xuanwu from "./zh-CN/strings/xuanwu.json" with { type: "json" };
import EN_Agents from "./en-US/strings/agents.json" with { type: "json" };
import EN_App from "./en-US/strings/app.json" with { type: "json" };
import EN_Cli from "./en-US/strings/cli.json" with { type: "json" };
import EN_Config from "./en-US/strings/config.json" with { type: "json" };
import EN_Db from "./en-US/strings/db.json" with { type: "json" };
import EN_Domain from "./en-US/strings/domain.json" with { type: "json" };
import EN_Events from "./en-US/strings/events.json" with { type: "json" };
import EN_Http from "./en-US/strings/http.json" with { type: "json" };
import EN_Integrations from "./en-US/strings/integrations.json" with { type: "json" };
import EN_Mcp from "./en-US/strings/mcp.json" with { type: "json" };
import EN_Nodes from "./en-US/strings/nodes.json" with { type: "json" };
import EN_Notifications from "./en-US/strings/notifications.json" with { type: "json" };
import EN_Pi from "./en-US/strings/pi.json" with { type: "json" };
import EN_Providers from "./en-US/strings/providers.json" with { type: "json" };
import EN_Release from "./en-US/strings/release.json" with { type: "json" };
import EN_Runner from "./en-US/strings/runner.json" with { type: "json" };
import EN_Schedule from "./en-US/strings/schedule.json" with { type: "json" };
import EN_Skills from "./en-US/strings/skills.json" with { type: "json" };
import EN_Usage from "./en-US/strings/usage.json" with { type: "json" };
import EN_Xuanwu from "./en-US/strings/xuanwu.json" with { type: "json" };

export const ZH_TEXT: Readonly<Record<string, string>> = Object.freeze({
  ...ZH_Agents,
  ...ZH_App,
  ...ZH_Cli,
  ...ZH_Config,
  ...ZH_Db,
  ...ZH_Domain,
  ...ZH_Events,
  ...ZH_Http,
  ...ZH_Integrations,
  ...ZH_Mcp,
  ...ZH_Nodes,
  ...ZH_Notifications,
  ...ZH_Pi,
  ...ZH_Providers,
  ...ZH_Release,
  ...ZH_Runner,
  ...ZH_Schedule,
  ...ZH_Skills,
  ...ZH_Usage,
  ...ZH_Xuanwu,
});
export const EN_TEXT: Readonly<Record<string, string>> = Object.freeze({
  ...EN_Agents,
  ...EN_App,
  ...EN_Cli,
  ...EN_Config,
  ...EN_Db,
  ...EN_Domain,
  ...EN_Events,
  ...EN_Http,
  ...EN_Integrations,
  ...EN_Mcp,
  ...EN_Nodes,
  ...EN_Notifications,
  ...EN_Pi,
  ...EN_Providers,
  ...EN_Release,
  ...EN_Runner,
  ...EN_Schedule,
  ...EN_Skills,
  ...EN_Usage,
  ...EN_Xuanwu,
});
