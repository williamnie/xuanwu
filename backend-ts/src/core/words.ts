/** 只给人看。词条以中文原句为键，参数（原话、草稿、路径等）只插一次。 */
export type Language = "zh" | "en";
export const deviceLocale = (language: Language) => language === "en" ? "en-US" : "zh-CN";
export const phrases = {
  "正在整理上下文": "Preparing context", "正在重建上下文": "Rebuilding context",
  "正在排队": "Queued", "正在调用工具": "Using a tool",
  "整理上下文": "Context upkeep",
  "补查间隔": "Check interval", "{0} 分钟": "{0} minutes",
  "这是一条测试通知": "This is a test notification",
  "Pi SDK {0} 已发布，玄武还在用 {1}。记得升级，以免错过新模型。": "Pi SDK {0} is available. Xuanwu is using {1}. Upgrade to keep the model list up to date.",
  "{0} 写好了": "Wrote {0}",
  "{0} 改好了，原来的留在 {1}": "Updated {0}. Backup saved at {1}",
  "，": ", ", "；": "; ", "、": ", ",
  "A{0} 做过一次，结果不明，再做可能会重复": "A{0} was attempted before. The outcome is unknown. Retrying may duplicate it.",
  "一模一样的动作 {0} 做成过一次": "This action already succeeded at {0}.",
  "按长期授权 G{0}": "Using permission G{0}",
  "{0} {1} 说的，隔太久了，不按长期授权 G{2} 直接做": "{0} asked at {1}. It’s too late to use permission G{2} automatically.",
  "主人": "You", "网页": "Web", "程序": "System", "闹钟": "Alarm", "提醒": "Reminder", "停止按钮": "Stop button",
  "玄武": "Xuanwu", "主动": "Xuanwu", "本机": "This computer", "钉钉": "DingTalk", "飞书": "Feishu",
  "网页上要改": "Web settings change", "有人在玄武的网页上按了这个。不是你按的就点不做。": "Someone requested this on the web. Decline if it wasn't you.",
  "同意": "Approve", "不做": "Decline", "取消": "Cancel", "停下": "Stop", "在办": "Running", "正在想": "Thinking",
  "按住了": "On hold", "马上要做": "Starting soon", "长期授权": "Standing permission", "等你点": "Waiting for approval",
  "你说了话，先按住，读完再决定。还没有做": "On hold while I read your message. Nothing has run yet.",
  "准备开始": "Getting ready", "{0}提的": "Requested by {0}", "{0}：{1}": "{0}: {1}", "等“{0}”": "Waiting for “{0}”",
  "有 {0} 件等你": "Pending items: {0}", "玄武有话跟你说": "Xuanwu has a message for you",
  "（原定 {0}，当时没在运行）": " (scheduled for {0}, while Xuanwu was offline)",
  "（这次没有写回话，下面是这一回合做的事）": "No written reply this time. Here’s what I did.",
  "{0}你的话我收着了，恢复了接着办。提醒和停止按钮照常能用。": "{0} I saved your message and will continue when the model is available. Reminders and the Stop button still work.",
  "暂无计价": "price unavailable", "{0} 美元": "USD {0}", "估算": " (estimated)",
  "还有 {0} 笔没有价格，没算在钱里。": "{0} unpriced entries were excluded. ",
  "今天已折合 {0}，达到你定的 {1} 美元提醒线。主脑 {2}，代码活{3} {4}。{5}我照常办事，要停就按停止。": "Today’s cost reached {0}, hitting your USD {1} alert. Main model {2}, coding jobs{3} {4}. {5}I’ll keep working unless you press Stop.",
  "全停了。{0}": "Stopped all work. {0}", "本来也没有在办的事": "Nothing was running.",
  "{0} 个闹钟暂停了，写好文字的提醒照响": "Paused {0} alarms. Written reminders will still be delivered.",
  "你有 {0} 句话我还没看，也不办了": "Dropped {0} unread messages from you",
  "T{0} {1} 停了": "Stopped T{0} {1}", "T{0} 已经办完了，没有要停的": "T{0} is already done.",
  "R{0} 取消了，不会再响": "Cancelled R{0}. It won’t ring again.",
  "J{0} 本来就没在跑": "J{0} wasn’t running.", "J{0} 停了{1}": "Stopped J{0}{1}", "，停在：{0}": " at {0}",
  "没收到执行器的回话": "No response from the worker", "执行器没有回话，可能还在跑": "The worker didn’t respond and may still be running",
  "手上那一步还没停下来，做完那一步才会停": "It will stop after the step it’s on",
  "还剩 {0} 个进程没退出": "{0} processes are still running", "J{0} 未确认停下：{1}": "Couldn’t confirm that J{0} stopped: {1}",
  "A{0} 正在做，叫停了，可能已经做了一半：{1}": "Asked A{0} to stop. Some steps may already be done: {1}",
  "A{0} 已经在路上了，拦不住，可能已经做成。先用 check_action 查结果": "A{0} is already underway and can’t be stopped. Check the result first.",
  "A{0} 用不着取消：{1}": "A{0} no longer needs cancelling: {1}", "A{0} 取消了，没有做：{1}": "Cancelled A{0} before it ran: {1}",
  "做成了": "Done", "没做成": "Failed", "生效了：{0}": "Now active: {0}", "先没做，那边有新情况，我重新看一眼：{0}": "Not done yet. Something changed there, so I am taking another look: {0}", "（{0}）": " ({0})",
  "按长期授权 G{0}（{1}提的）：{2}": "Using permission G{0} for {1}: {2}",
  "再核对时，觉得那句话不是在要这个": "This may not be what was requested.",
  "需要逐条确认": "Approve each item separately.", "没来得及核对那句话": "Couldn’t verify the request in time.",
  "授权到期了": "Permission expired", "单次超过上限": "Over the per-action limit", "次数用完了": "No uses left", "总额不够了": "Over the total limit",
  "暂停了": "Paused", "关掉了": "Off", "生效中": "Active", "等主人点": "Awaiting approval", "没点，过期了": "Expired without approval", "没生效，收起了": "Withdrawn, never active",
  "任何内容": "Any content", "全部": "All", "每天": "per day", "每周": "per week", "每月": "per month",
  "G{0} 禁止：{1}（{2}），{3}": "G{0} Block {1} ({2}), {3}",
  "，单次不超过 {0}、{1}一共不超过 {2}": ", up to {0} each and {2} total {1}",
  "G{0} 长期授权（{1}）：{2} 可以触发 {3}（{4}），{5}最多 {6} 次{7}，到 {8}，{9}": "G{0} Standing permission ({1}): {2} can trigger {3} ({4}) up to {6} times {5}{7}, until {8}, {9}",
  "{0}（账号未核实，不能自动执行）": "{0} (unverified account, cannot run automatically)",
  "对方已收到": "Delivered", "测试环境已更新": "Test environment updated", "生产已更新": "Production updated", "付款成功": "Payment sent", "已删除": "Deleted", "带到了": "Delivered", "报名成功": "Registered",
  "发给{0}：“{1}”": "Send to {0}: “{1}”", "部署到测试环境：{0} {1}": "Deploy {0} {1} to test", "上生产：{0} {1}": "Deploy {0} {1} to production",
  "付款给{0} {1} 元（{2}）": "Pay {0} CNY {1} ({2})", "删除：{0}": "Delete: {0}", "带话给“{0}”：{1}": "Tell “{0}”: {1}",
  "报名活动 {0} {1}": "Register for {0} {1}", "改技能“{0}”\n{1}": "Edit skill “{0}”\n{1}", "派活（{0}）：{1}": "Assign job ({0}): {1}",
  "跑命令": "Run command", "跑了命令": "Ran command", "在 {0} 上：": "On {0}: ", "从 {0} 拿 {1} 到 {2}": "Copy {1} from {0} to {2}",
  "写文件：{0}\n{1}": "Write file: {0}\n{1}", "改文件：{0}\n原来：{1}\n改成：{2}": "Edit file: {0}\nBefore: {1}\nAfter: {2}",
  "挪 {0} 个文件：\n{1}{2}": "Move {0} files:\n{1}{2}", "放进回收站 {0} 个：\n{1}{2}": "Move {0} items to Trash:\n{1}{2}", "\n还有 {0} 个": "\n{0} more",
  "{0}发给{1}：“{2}”": "{0} message to {1}: “{2}”", "无": "None",
  "Gmail 原信已无法核对，请撤销这张卡": "Can’t verify the original Gmail message. Cancel this card.",
  "Gmail 回信（{0}）\n收件人：{1}\n抄送：{2}\n主题：{3}\n正文：\n{4}": "Gmail reply ({0})\nTo: {1}\nCc: {2}\nSubject: {3}\nBody:\n{4}",
  "放行 {0}": "Allow {0}", "不再拦 {0}": "Unblock {0}", "日期不对": "Invalid date", "先写要找的话": "Enter a search term", "找不到这句话": "Message not found",
  "发出去了": "Sent", "回信已发出": "Reply sent", "原信或邮箱别名已变，请重新起草": "The original message or alias changed. Draft a new reply.",
  "没有这个文件或目录": "File or folder not found", "没有权限": "Permission denied", "这不是目录": "Not a folder", "这是目录，不是文件": "Expected a file, found a folder", "那里已经有同名的了": "That name is already taken",
  "那台电脑没连着，连上就送": "The computer is offline. I’ll send when it reconnects.", "它还在干活，停下就送": "I’ll send when the agent is idle.",
  "那台电脑没回音，再问问": "No response from the computer. Retrying.", "玄武中途重启了，这句没送出去": "Xuanwu restarted before sending this message.",
  "等了 10 分钟，它一直没停下，这句没送": "The agent was still busy after 10 minutes. Message not sent.",
  "等了 10 分钟，那台电脑一直没连上，这句没送": "The computer was still offline after 10 minutes. Message not sent.",
  "命令{0}": "Command{0}", "{0} 的命令{1}": "{0} command{1}", "{0}{1}": "{0} {1}",
  "上一句它还在办，请等它停下再说": "Wait for the agent to finish before replying.", "那台电脑说没收到": "The computer did not receive it.",
  "巡视": "Scheduled check", "夜里收尾": "Nightly review", "主人说的": "You told me",
  "开始看 {0}": "Processing {0}", "模型出错：{0}": "Model error: {0}", "动手：{0}{1}": "Started: {0}{1}",
  "结果不清楚：{0}，{1}": "Outcome unknown: {0}, {1}", "停止：{0}": "Stop: {0}", "主人按了停止": "You pressed Stop",
  "连网": "Connected", "拦下，没登记的地址": "Blocked unregistered address", "分拣没分成：{0}": "Sorting failed: {0}",
  "分拣：{0}，{1}": "Sorted {0}: {1}", "叫醒": "Notify now", "进汇报": "Include in report", "只存着": "Save only",
  "技能的文件被改了，已经换回原样：{0}": "Restored changed skill files: {0}", "没成，退出码 {0}": "Failed with exit code {0}",
  "主脑": "Main model", "帮手": "Helper", "分拣": "Sorting", "起名": "Title", "代码活": "Coding", "以前没分": "Unclassified",
  "没有价格": "Unpriced", "模型未知": "Unknown model", "估算 ": "Estimated ", "不到 0.0001": "under 0.0001", "，按输入价估": ", estimated at input rate",
  "（只报了总数{0}）": " (only total reported{0}) ", "（新输入 {0}，缓存读 {1}、写 {2}，输出 {3}）": " (input {0}, cache reads {1}, writes {2}, output {3}) ",
  "{0} 开工了": "{0} started", "{0} 在跑：{1}": "{0} is running: {1}", "{0} 跑过：{1}": "{0} ran: {1}", "（退出码 {0}）": " (exit code {0})",
  "{0} 连回来了": "{0} reconnected", "等 {0} 连回来": "Waiting for {0} to reconnect",
  "{0} 没连着，活可能还在那边跑，等它连回来": "{0} is offline. Work may still be running. Waiting for it to reconnect.",
  "{0} 重启过，让它接着干": "{0} restarted. Resuming work.",
  "在查": "Researching", "排队，前面还有活在查": "Queued behind other research", "排队，前面还有活在办": "Queued behind other jobs",
  "主人答了，接着做": "Resuming after your reply", "重启过，接着做": "Resuming after restart", "开工了": "Started", "搜": "Search", "读": "Read",
  "等主人点：{0}": "Waiting for approval: {0}", "没做成，等玄武定": "Failed, awaiting review", "做完了，等玄武验": "Done, awaiting review",
  "主人叫停，退回待定": "Stopped by you and returned to triage", "读了一份钉钉文档": "Read a DingTalk document", "搜了钉钉文档：“{0}”": "Searched DingTalk documents for “{0}”",
  "从 {0} 拿了 {1} 到 {2}": "Copied {1} from {0} to {2}",
  "项目": "Project", "看会话": "View session", "在等你批准": "Waiting for approval", "要你批准": "Approval required",
  "要到电脑上它自己的终端里点": "Approve in the terminal on your computer.", "一个工具": "a tool",
  "{0} 想跑一条命令": "{0} wants to run a command", "{0} 想改文件": "{0} wants to edit files", "{0} 想用 {1}": "{0} wants to use {1}",
  "只这一次": "Just once", "这个会话都行": "This session", "以后都行": "Always", "不同意": "Deny", "先不看": "Dismiss",
  "没送到": "Not delivered", "没说原因": "No reason given", "你说的是：{0}": "You said: {0}", "在问你": "Waiting for you", "跑完了": "Finished",
  "现在送不进去": "Can’t send right now", "还不知道名字": "Unknown name", "单聊": "Chat", "群": "Group",
  "{0}里任何一个单聊": "Any direct chat on {0}", "{0}里任何一个群": "Any group on {0}", "{0}里任何人和群": "Anyone on {0}",
  "查了{0}通讯录：{1}": "Looked up {1} in {0} contacts", "取了{0}附件 {1}": "Fetched {0} attachment {1}", "翻了{0}聊天：{1}": "Read {0} chat: {1}", "搜“{0}”": "Search for “{0}”",
  "代码 agent": "Coding agent", "（接着 {0}）": " (continuing {0})", "做完推送": "push when done", "做完上线": "deploy when done", "会上线": "will deploy", "不改代码，只推送": "push only, no code changes", "不改代码，只上线": "deploy only, no code changes",
  "派 {0} 做 {1}{2}：{3}": "Assign {1} to {0}{2}: {3}", "派 {0} 看 {1}：{2}": "Ask {0} to review {1}: {2}",
  "安装技能：{0}{1}": "Install skills: {0}{1}", "{0}，来自 ": "{0} from ",
  "接上 MCP 服务 {0}：{1}": "Connect MCP server {0}: {1}", "（带 {0}）": " (with {0})", "给 MCP 服务 {0} 定级：{1}": "Set permissions for MCP server {0}: {1}",
  "删掉 MCP 服务 {0}": "Remove MCP server {0}", "用 {0} 的 {1}：{2}": "Use {0} tool {1}: {2}", "用了 {0} 的 {1}：{2}": "Used {0} tool {1}: {2}",
  "改名叫": "Rename to", "默认在哪台做": "Default machine", "默认的目录": "Default folder", "默认派给": "Default agent", "模型": "Model", "想多深": "Reasoning effort", "速度": "Speed",
  "做什么的": "Purpose", "环境和网址": "Environments and URLs", "怎么上线": "Deployment", "谁负责什么": "Responsibilities", "要留意的": "Notes", "别名": "Aliases",
  "以后不列出来": "Hide", "重新列出来": "Show", "去掉": "Remove", "改项目 {0}\n{1}": "Edit project {0}\n{1}", "改了项目 {0}：{1}": "Edited project {0}: {1}",
  "待定": "Triage", "排队": "Queued", "在做": "In progress", "等你": "Waiting for you", "完成": "Done",
  "开始做 {0}{1}\n{2}": "Start {0}{1}\n{2}", "{0} 挪到“{1}”{2}": "Move {0} to “{1}”{2}", "，{0} 个{1}": ", {0} {1}",
  "开始做 {0} 个 issue{1}{2}\n{3}": "Start {0} issues{1}{2}\n{3}", "{0} 张图片": "{0} images",
  "新建 Issue：{0}｜{1}": "Create issue: {0} | {1}", "现在再试 {0}": "Retry {0} now", "建 issue": "Create issue", "改 {0}": "Edit {0}",
  "把 {0} 排到 {1} {2}": "Place {0} {2} {1}", "前面": "before", "后面": "after",
  "R{0} 恢复了": "Resumed R{0}", "在做了": "Running", "结果不清楚": "Outcome unknown", "取消了": "Cancelled", "过了时间，没有做": "Expired without running",
  "倒数中，{0} 秒后开始，可以取消": "Starting in {0} seconds. You can cancel.", "马上开始": "Starting shortly", "已安排": "Scheduled",
  "记下": "Saved", "更新": "Updated", "{0}待办 T{1} {2}：{3}": "{0} to-do T{1} {2}: {3}", "办完了": "Done", "停了": "Stopped",
  "定了{0} R{1}：{2} {3}": "Set {0} R{1}: {2} {3}", "记住了：{0}": "Remembered: {0}", "忘掉了 {0}": "Forgot {0}",
  "改了“什么该叫我”：{0}": "Updated notification preferences: {0}", "改了技能：{0}。{1}": "Updated skill {0}. {1}", "学会了技能：{0}": "Learned skill: {0}",
  "放进下次汇报": "Added to the next report", "告诉主人": "Told you", "派出去了 J{0}：{1}。做完会另外来信": "Started J{0}: {1}. I’ll report back when it finishes.",
  "放行 A{0}": "Released A{0}", "查清了 A{0}：{1}": "Checked A{0}: {1}",
  "配一台新的{0}：{1}{2}": "Pair a new {0}: {1}{2}", "桌宠": "desktop pet", "干活的电脑": "worker computer", "手机": "phone",
  "。它能替你说话、点同意": ". It can speak and approve requests on your behalf.",
  "让玄武能看：{0}": "Give Xuanwu read access to {0}", "解除禁止": "Unblock", "恢复授权": "Restore permission",
  "接上钉钉，以后把这个号说的话当成你说的：{0}": "Connect DingTalk and treat this account’s messages as yours: {0}",
  "正在试 {0} 的额度有没有恢复": "Checking whether {0} quota has reset", "等 {0} 额度恢复，{1}": "Waiting for {0} quota to reset, {1}",
  "约 {0}": "around {0}", "每 30 分钟试一次": "checking every 30 minutes",
  "{0}。排队的活会自动接着做，也可以在看板上点“现在再试”。": "{0}. Queued jobs will resume automatically. You can also select “Retry now” on the board.",
  "排队的 {0} 退回待定": "Moved queued issues {0} back to triage",
} as const;

type Phrase = keyof typeof phrases;
type Slots<K extends string> = K extends `${string}{${number}}${infer Rest}` ? [string | number, ...Slots<Rest>] : [];
export type Translate = <K extends Phrase>(key: K, ...args: Slots<K>) => string;
const render = (text: string, args: (number | string)[]) => text.replace(/\{(\d+)\}/g, (_, n) => String(args[n]));
export const chinese: Translate = (key, ...args) => render(key, args);
const english: Translate = (key, ...args) => render(phrases[key], args);
export const words = (language: Language = "zh") => language === "en" ? english : chinese;
export function writeReceipt(t: Translate, file: string, original?: string) {
  return original ? t("{0} 改好了，原来的留在 {1}", file, original) : t("{0} 写好了", file);
}
export function fixed(t: Translate, text: string) {
  return Object.hasOwn(phrases, text) && !text.includes("{") ? t(text as keyof typeof phrases) : text;
}

/** 执行机也可能是旧版本，原始进度留给模型，只处理程序生成的前后缀。 */
export function progressText(t: Translate, text: string): string {
  if (t === chinese || !text) return text;
  const step = /^(搜|读|等主人点)：([\s\S]*)$/.exec(text);
  if (step) return t("{0}：{1}", fixed(t, step[1]), step[2]);
  const run = /^(\S+) (在跑|跑过)：([\s\S]*)$/.exec(text);
  if (run) return t(run[2] === "在跑" ? "{0} 在跑：{1}" : "{0} 跑过：{1}", run[1], run[3].replace(/（退出码 (-?\d+)）$/, (_, code) => t("（退出码 {0}）", code)));
  for (const key of ["{0} 开工了", "{0} 连回来了", "{0} 没连着，活可能还在那边跑，等它连回来", "{0} 重启过，让它接着干"] as const) {
    const suffix = key.slice(3);
    if (text.endsWith(suffix)) return t(key, text.slice(0, -suffix.length));
  }
  const reconnect = /^等 (.+) 连回来$/.exec(text);
  return reconnect ? t("等 {0} 连回来", reconnect[1]) : fixed(t, text);
}
