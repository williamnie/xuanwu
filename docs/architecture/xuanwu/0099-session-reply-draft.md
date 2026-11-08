# ADR-XW-0099 §2.11 手机继续桌面会话（已批准修订）

2026-11-07 用户批准 Codex、Claude 与远程节点全部支持。正式合同见 [ADR §2.11](0099-mobile-app-conversation-first.md#211-桌面上的-claude--codex-会话提醒查看与继续对话)。本文件保留原路径，替代旧草案。

- P1：已配对 App → 会话归属 → 本机/节点同一 continuation executor；原生 UUID 与 cwd/allowedRoots 双重核验，幂等入库与目标机投递日志。
- Codex 复用现有 app-server 的 thread/resume + turn/start；原生 rollout 忙碌时登记并退避等空闲，身份或目录无法核验时拒绝，不采用旧草案的 queue/headless 方案。
- Claude 复用 herdr：查用户各 session 的活 pane；等待 Stop + idle 后输入，已关闭的会话在玄武专用 session 按原目录 --resume，不改会话 ID，不降级 -p。
- 状态及 message_id 绑定轮次直接入库；全局 native hooks 与受管执行器事件归并，保持 agent_report 只写上报的权限边界。
- P2：水蓝 composer、语音、乐观消息及状态；P3：网页待回复卡接入 Runs 外部会话入口，复用同一 continuation 服务及独立桌面鉴权路由。每阶段交给 Claude review，全部留工作区不提交。

节点部署需要同步支持 sessions.inspect/send/status 版本 1。现有节点没有自动升级机制：按 [发布手册](../../runbooks/release-upgrade-rollback.md) 获取并验证对应平台新包，在执行节点替换原 xuanwu 可执行文件，重启现有 xuanwu-node 用户服务（systemd: systemctl --user restart xuanwu-node；launchd 按 xuanwu node install 生成的同名服务操作）。保留 node.json/令牌/allowedRoots；中心显示重连后，再点「安装 hooks」更新本机脚本与归属令牌。此改动不代用户升级运行中的节点。
