# 网页待回复会话与续聊验收

2026-11-08，隔离临时 SQLite + 当前源码 Vite 页面，有窗口 Chrome（Xvfb 虚拟显示）。全部会话、机器和回复均为构造数据，没有向真实 Codex/Claude 或用户已有会话投递。原浏览器扩展 captureScreenshot 超时，完成状态检查后关闭自己的标签，改用隔离有窗口实例截图；没有重启用户 Chrome、激活用户标签或修改浏览器配置。

- `inbox-{light,dark}-{1280,760}.png`：同一 App 投影的两张「在问你」，标题跳过构造的 ocs 注入；Request card 两个操作都为 secondary，窄屏操作组下移。
- `session-{light,dark}-{1280,760}.png`：可用会话、GFM 表格/任务列表/代码、单一 composer、恢复命令。
- `offline-{light,dark}-390.png`：机器离线，输入禁用、原因和复制命令可读。
- `queued-light-760.png`、`queued-dark-1280.png`：等电脑空闲及明确原因；`completed-dark-1280.png`：模拟回复完成并归并为一轮。
- `layout-audit.json`：浅深色 × 1280/980/760/390 × inbox/session 共 16 组；0 页面横向溢出、0 卡片操作越界，会话页仅 1 个 composer。浅色 760 和离线 390 的输入控件均在视口内。

交互实测：草稿离开/返回保持；一次模拟发送先变「等电脑空闲」，解除模拟 busy 后变「完成」，后端 delivery 计数为 1；网页先不看后，网页与 App 的待回复计数同时从 2 到 1。浏览器操作均只作用于隔离夹具。

截图是人工验收证据，自动回归由全局样式合同、请求适配器、reply controller、Markdown 和后端 HTTP 测试提供。测试命令与取舍详见 [G1–G3 验证记录](../../../architecture/xuanwu/0099-session-reply-web-validation.md)。
