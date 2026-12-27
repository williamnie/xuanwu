# 发布、升级与回滚运行手册

## 1. Authority 与兼容边界

- 发布代码的 source of truth 是发布 tag 指向的 Git commit；GitHub Release 只是该 revision 的交付投影。
- `release.json`、压缩包内后端 `--version`、前端 build version 和 tag 必须完全一致。`checksums.txt` 绑定所有平台压缩包与 `release.json`；仓库公开时，GitHub Actions 再为这些 digest 生成 signed build provenance。个人账户下的私有 GitHub 仓库不支持 artifact attestations，因此私有预发布只能依赖 checksum，不能冒充已签名产物。
- 运行数据的唯一 source of truth 仍是 `${XUANWU_STATE_DIR}/runner.db`。升级快照只保存 Runner-owned binary、web、Supervisor package 和运维脚本，不复制数据库、token、`.env` 或用户 artifact。
- 当前 release 文件没有双写/双读窗口。数据库 migration 仍由既有 forward-only `schema_migrations` 执行，兼容合同是 `xuanwu.storage-compat.v1`；不能以 release snapshot 替代数据库备份。
- 新发布清单的可选 `qoder_cli_version` 声明包内冻结的 Qoder CLI 版本，安装器必须验证其与可执行文件一致；字段缺失的历史发布包继续校验 `1.1.23`。非法字段或版本不匹配均拒绝安装，升级/回滚继续保留各自完整的 Qoder runtime。

- 新玄武的压缩包叫 `xuanwu-core_<系统>_<架构>.tar.gz`，老玄武（v0.4.5 及更早）的叫 `xuanwu_<系统>_<架构>.tar.gz`。老的 `xuanwu-update` 认不出新包，会在下载时报 404 停下，原来的程序和服务不动。从老玄武升级要重新运行 README 里的安装命令，用新的安装脚本。不要再用老名字发布新玄武。

## 2. 发布人操作

1. 确认依赖 issue、focused tests、六条 Golden Journey 和容量门禁已通过，工作区只包含本次 release 内容。
2. 将 `CHANGELOG.md` 的 `Unreleased` 内容整理到新的 `## [MAJOR.MINOR.PATCH]`，并在本文件 [Migration notes](#migration-notes) 记录 schema、配置或 operator action。
3. 本地执行变更相关测试，再按下例预检本机安装包（替换为待发布版本和对应平台）。`XUANWU_DEFER_BACKEND_TESTS=1` 将后端全量测试交给 Release 工作流，单独打包需要全量测试时去掉该参数。

   ```bash
   XUANWU_VERSION=v0.2.0 XUANWU_ENFORCE_RELEASE=1 \
     XUANWU_DEFER_BACKEND_TESTS=1 ./scripts/package-release.sh bun-darwin-arm64
   (cd dist/release && shasum -a 256 -c checksums.txt)
   tar -xOf dist/release/xuanwu-core_darwin_arm64.tar.gz ./xuanwu.build.stamp
   ```

4. 经非 LLM 发布审批后创建并 push `v*` tag。`.github/workflows/release.yml` 会固定标签对应的 commit，并行运行四个 Bun 测试分片和四平台打包。全部成功后，发布任务重新核对标签、清单版本、commit 和 SHA-256；公开仓库使用 GitHub OIDC/Sigstore 生成 signed provenance，私有仓库明确跳过该不可用能力，最后写 GitHub Release。该外部写操作由 GitHub Actions run、tag 和 release event 审计；不要从 issue agent 自动 push tag。
5. 下载一个匹配平台的资产并验证：

   ```bash
   gh attestation verify xuanwu-core_darwin_arm64.tar.gz \
     --repo williamnie/xuanwu \
     --signer-workflow williamnie/xuanwu/.github/workflows/release.yml
   shasum -a 256 -c checksums.txt
   ```

如果 changelog 没有精确版本 heading、版本不是 `vMAJOR.MINOR.PATCH`、测试失败，或公开仓库的 provenance 无法生成，pipeline 必须失败，不发布部分资产。

## 3. 安装与更新检查

仓库公开并重新发布带 attestation 的资产后，生产安装建议要求 signed provenance 验证；需要本机已有 `gh`：

```bash
export XUANWU_VERIFY_ATTESTATION=require
curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash
xuanwu --version
xuanwu-daemon doctor
```

日常只读检查不会修改 service 或 state：

```bash
xuanwu-update check --json
```

Release 安装版也可以在“设置 → 项目 → 安全升级”中发起升级。该入口不会让 Core
直接替换自身：Core 只写入权限为 `0600` 的升级任务，再触发独立的
`com.xiaobei.xuanwu.updater` launchd job 或 `xuanwu-updater.service` systemd user unit。
updater 会先把备份写到默认的 `${XUANWU_STATE_DIR}-backups`（可用
`XUANWU_BACKUP_DIR` 覆盖），完成 checksum、SQLite `quick_check` 和隔离 import
恢复演练后，才调用固定目标版本的 installer。升级期间页面可以短暂断开；Core 恢复后
`GET /api/system/update` 会继续返回同一 job 的 `pending/running/succeeded/failed` 状态。
源码开发运行时不会注册或触发自身升级。

Release 安装版 Core 会在启动约 30 秒后执行首次检查，之后每 6 小时检查一次；网页认证完成后
也会立即读取同一检查结果。发现新版本时，网页显示可直接启动安全升级的全局对话框，并向已配置
且能解析唯一默认目标的 Feishu、Telegram 通道分别投递一次。IM 幂等键按
`release_update:<version>` 与 channel 隔离，同一版本的重复检查不会重复发送；投递继续使用
既有 `sync_outbox`、connector allowlist、receipt 与重试机制。网页“稍后提醒”只暂缓当前浏览器
6 小时，不会关闭服务端 IM 通知。

无人值守调度可以周期性执行 `check`；只有结果中的 `update_available=true` 才进入独立的受控 `upgrade` step。升级必须提供已验证备份引用、非 LLM actor、原因与 audit ref：

```bash
xuanwu-update upgrade \
  --apply \
  --actor release-automation \
  --actor-kind system \
  --audit-ref 'change:2026-07-18-001' \
  --reason 'approved scheduled upgrade' \
  --backup-ref 'backup-manifest:sha256:<digest>' \
  --confirm-backup-tested
```

工具会发现 latest、保存旧 release-owned files、调用固定版本 installer、验证 checksum/可选 attestation、重启并等待 `/health`。失败时会尝试恢复旧 release snapshot。每个 requested/applied/failed 结果都追加到 `$XUANWU_LOG_DIR/release-upgrade.log`；不得把 token 或 passphrase 写进 actor/reason/ref。
默认只保留最近 3 个 release snapshot；可以用 `XUANWU_RELEASE_RETENTION` 调整。自动删除旧 snapshot 同样记录 `snapshot-prune` audit，并且永远不删除数据库、备份、token、uploads 或 artifacts。

## 4. Migration notes

### v0.4.0

- 新增迁移 144–157。从 v0.2.15 升级也会执行下方 v0.3.0 的迁移。升级前请备份并验证 runner.db，回滚时一并恢复对应版本的数据库。
- Android APK 和 macOS 桌宠独立安装。手机与中心须在同一局域网，推送需按 [App 配置说明](../../mobile/README.md) 配置中心端 FCM 服务账号。

### v0.3.0

- migration：相对 `v0.2.15` 新增 `090`–`143`，沿用 `xuanwu.storage-compat.v1`。大部分是新增表、列和索引，以下会改写已有数据：
  - `102_pi_soul`：首次建立 Soul 时从原表达风格设置迁移；旧表保留。
  - `123`、`124`：清掉会话与项目的绑定，关闭未处理的绑定建议。
  - `125`–`127`：联系次数、放权次数和主动联系间隔仍为旧默认值的，改为不限；自定义值不变。
  - `128`：合并重复的记忆导入候选。`130`：按旧表重建桌面 Codex 轮次。
  - `135`：一次性定时任务改用新类型，已执行完的归档。`141`：重建 MCP 授权表以支持实例级授权。
- 回滚：没有演练过 `v0.2.15` 直接读取升级后的数据库。需要退回时，同时恢复 `v0.2.15` 完整 runtime 和升级前验证过的 `runner.db` 备份；升级后产生的数据不会保留。
- operator action：升级前备份并验证 `runner.db`，在隔离副本完成 migration 与恢复演练后再升级。远程节点与中心一起升级。
- 自动分拣改为默认开启：接入消息来源并配置模型后会消耗模型额度，可在「消息」页关闭。
- macOS 通知程序为临时签名（未公证），随安装包放在二进制旁的 `xuanwu.notifier/`；电脑通知默认关闭，首次试发时由系统询问权限。更新、快照与回滚一并处理该目录。
- 安全审计：定向升级 MCP SDK、Hono、zod、ws、cross-spawn、follow-redirects、body-parser、minimatch、qs、fast-uri、ip-address 及前端构建依赖。Qoder CLI 仍固定 `1.1.40`，其 `sharp 0.34.5` 沿用既有三项 high 上游例外，审计通过不代表这些漏洞已修复。

### v0.2.15

- migration：none，相对 `v0.2.14` 不修改数据库 schema，沿用 `xuanwu.storage-compat.v1`；最低可回滚 binary 为 `v0.2.14` 的完整 runtime。
- operator action：按常规流程备份并验证数据库；无需变更凭据、代理或模型配置。首启引导与 Supervisor 设置会在等待 OAuth 授权期间自动刷新状态。
- OAuth 排查：按页面“诊断 ID”检索 Core 服务日志中的 `[pi-oauth]`，或在 `pi_action_events` 的 `provider_oauth_*` 记录中查找同一 `result_json.attempt_id`。日志包含最后执行阶段、失败类别、耗时、白名单系统错误码及 token 交换 HTTP 状态；`proxy_env` 仅表示环境变量存在，不代表代理已生效或网络可达。未知异常不输出原始消息、堆栈或凭据对象。
- 浏览器回调成功页表示收到授权码；最终结果仍以玄武页面的授权状态与连接测试为准。此版本增加可观测性并修复状态刷新，不宣称已经修复所有环境中的 OAuth 登录失败。

### v0.2.14

- migration：相对 `v0.2.13` 新增 `087_pi_memory_history`（记忆 revision、历史、收据及停用/遗忘抑制）、`088_pi_memory_reflections`（复盘设置、游标与任务表）和 `089_runtime_activity_indexes`（活动读取与通知队列索引）。087 将既有手动来源的 advisory 记忆归一化为 `user_explicit`；没有删除既有表，沿用 `xuanwu.storage-compat.v1`。
- 最低可回滚 binary：`v0.2.13` 的完整 runtime。新增列、表与索引可保留；回滚二进制不会撤销 087 的 authority 归一化，恢复旧数据语义须另行授权并使用升级前验证过的数据库备份。
- operator action：升级前备份并验证 `runner.db`、`runner-settings.local.json` 及 `${XUANWU_STATE_DIR}/skill-library`；在隔离副本完成 migration/恢复演练后执行升级。自动复盘默认关闭，不批量启用项目；GitHub 接管和经验模板保存继续要求显式配置或选择。
- Qoder CLI 保持 `1.1.40`；从 `v0.2.12` 及以前首次升级时，仍须使用识别 `qoder_cli_version` 的新版 installer。本次通过 GitHub Actions 构建四平台产物，并为公开仓库的 checksums 生成 signed provenance。
- 安全审计：定向更新 MCP SDK、Axios、brace-expansion、fast-uri、Hono、ip-address、proxy-addr 和 source-map-js。维护者在 2026-10-10 明确暂缓 Qoder；保留 `sharp 0.34.5` 的 `GHSA-f88m-g3jw-g9cj`、`GHSA-rgj7-g3m4-5g8c` 和 `GHSA-wq5f-xc86-pv6w` 三项 high 上游例外，发布检查通过不代表这些漏洞已修复。

### 2026-09-29 development redeploy：Pi 记忆首期与验收修复

- migration：`087_pi_memory_history` 为记忆增加 revision、历史、收据和停用/遗忘抑制记录，并将既有手动来源的 advisory 记忆标记为 user_explicit；`088_pi_memory_reflections` 增加复盘设置、游标与任务表。没有删除既有表，沿用 `xuanwu.storage-compat.v1`。
- 最低可回滚 runtime：部署前的 `36053d7f`。新增列/表可保留；回滚二进制不会撤销 087 的 authority 归一化，完整恢复旧数据语义需另行授权并使用部署前备份。
- operator action：在 fresh SQLite 副本完成 preflight/forward/rollback 演练，随后用 `./redeploy.sh` 保存正式库备份及 runtime 快照；上线后核对 087/088、Web/Core/Agentic、运行 stamp 和 SSE 断线恢复。
- 复盘默认关闭，本次不批量启用正式项目；原始目标与授权说明在执行、PI 验收及续跑中统一，目录锁释放仍以可验证的安全条件为准。

### v0.2.13

- migration：`084_supervisor_natural_instructions` 仅替换仍使用旧内置默认文案的 Supervisor 指令；`085_runtime_read_indexes` 增加 7 个运行时查询索引；`086_github_issue_cases` 增加 GitHub Case 表及关联索引。没有删表，继续使用 `xuanwu.storage-compat.v1`。
- 最低可回滚 binary：`v0.2.12` 的完整 runtime。旧版本不使用新增 GitHub Case 表和技能库；回滚不删除这些数据。084 修改后的默认文案不会随二进制回滚自动恢复，自定义文案不受该 migration 影响。
- operator action：升级前备份并验证 `runner.db`、`runner-settings.local.json` 及新增的 `${XUANWU_STATE_DIR}/skill-library`。GitHub 自动接管和 Jev 辅助技能须显式配置，不会因升级自动启用。
- Qoder CLI 从旧 Release 的 `1.1.23` 升级至 `1.1.40`，首次跨版本安装必须使用支持 `qoder_cli_version` 的新版 installer；详见下方 Qoder 升级说明。
- 本次采用本地四平台构建与人工授权上传，不执行 GitHub Actions，不提供 GitHub OIDC/Sigstore attestation；以发布 tag、`release.json` 和 SHA-256 checksums 对照产物。安装器默认 `auto` 模式仍校验 checksum 并提示缺少 signed provenance；显式要求 `XUANWU_VERIFY_ATTESTATION=require` 的环境不能将本次发布视为已签名产物。
- 安全审计：Tiptap `3.30.5`、Hono `4.13.5` 消除本次对应告警。维护者在 2026-09-28 明确暂缓 Qoder，`sharp 0.34.5` 的 `GHSA-f88m-g3jw-g9cj` 与 `GHSA-rgj7-g3m4-5g8c` 保留为精确允许清单中的已知高风险例外；不能将审计门禁通过解释为全部依赖零漏洞。

### 2026-09-09 development redeploy：运行时性能优化

- migration：`085_runtime_read_indexes`，只为活跃 Run/Session、Guardian、通知路由及运行中 Work 增加 7 个索引，不删除表或改写业务记录。
- 可回滚到部署前 `167c5f98` runtime；新增索引可保留，数据库兼容合同仍为 `xuanwu.storage-compat.v1`。
- operator action：在新鲜 SQLite 副本完成 preflight/forward/rollback 演练，保留已验证备份，再使用 `./redeploy.sh`。上线后确认 `085`、7 个索引和 Web/Core/Agentic 健康。
- 运行行为：慢 SSE 连接超过 1 MiB 队列时断开并重取快照；异步日志队列和 Pi/Claude 历史读取超出资源预算时明确报错。没有新增 Provider、鉴权或自动运行配置。

### Qoder SDK 1.0.32 / CLI 1.1.40 升级

- migration：none，保持 `xuanwu.storage-compat.v1`；可回滚到 `v0.2.12` 的完整 runtime。
- operator action：`v0.2.12` 及以前的 Release 安装器将 CLI 版本固定为 `1.1.23`，不会识别新清单字段。首次跨越此版本边界时，须使用新版 `scripts/install-release.sh`，并沿用原安装目录、state 目录及验证过的数据库备份；不能直接依赖旧安装器完成这次 CLI 升级。源码部署继续使用 `./redeploy.sh`。
- 新安装器同时支持旧版无字段清单和新版 `qoder_cli_version` 清单；后续升级与回滚按包内版本校验。

### v0.2.12

- migration：none。相对 `v0.2.11` 没有新增、删除或修改数据库 schema，保持 `xuanwu.storage-compat.v1`。
- 最低可回滚 binary：`v0.2.11`；已生成的标题由 Codex 持久化，回滚不会清除已有标题。
- operator action：升级前按常规流程生成并验证 `runner.db` 备份；无需新增模型或鉴权配置。
  未指定标题的 Codex 会话默认复用 Supervisor 模型自动命名；配置不可用时保留原名。
  用户指定的标题及已有非空标题不会被批量修改，无额外数据迁移。

### v0.2.11

- migration：none。相对 `v0.2.10` 没有新增、删除或修改数据库 schema。
- 最低可回滚 binary：`v0.2.10`；本版本持久化合同保持兼容。
- operator action：升级前仍按常规流程生成并验证 `runner.db` 备份；没有额外配置迁移或默认值切换。

### v0.2.4

- migration：新增 additive migration `081_telegram_channel_runtime` 与
  `082_im_context_lifecycle`，只增加 Telegram/通用 IM cursor、delivery audit、context binding、
  rollover 表和索引，不删除或改写既有 authority 数据。
- 最低可回滚 binary：`v0.2.3`。旧 binary 会忽略新增表；回滚不会删除已记录的 cursor、binding、
  delivery receipt 或 rollover lineage，但 Telegram 与新 IM context lifecycle 能力在旧版本中不可用。
- operator action：升级前生成并验证 `runner.db` 备份；升级后检查 migration `081`、`082` 已完成。
  Telegram 默认不会因升级自动启用，只有显式配置 connector 与凭据后才开始接收消息。

### v0.2.3

- migration：none。本版本没有新增、删除或修改数据库 schema，也不执行数据维护。
- 最低可回滚 binary：`v0.2.2`；本版本持久化合同与 `v0.2.2` 兼容。
- operator action：升级前仍应按常规流程生成并验证 `runner.db` 备份；没有额外配置迁移或默认值切换。

### 2026-08-03 development redeploy：`067_compact_event_summary_created_at`

- 新增 additive migration `067_compact_event_summary_created_at`：为 compact event summary 增加自身 `event_created_at` 并从 `issue_events.created_at` 回填，不删除或改写 authority 数据。
- 本次 redeploy 只执行 schema forward 和新写入/告警逻辑；不自动切换 compact reader、不删除 legacy projection、不归档或删除 raw events，也不执行 live vacuum。
- 最低可回滚 runtime 为当前 `v0.2.0`：在 compact v2 consumer-zero、legacy retirement 和 raw delete 尚未执行前，额外列对旧 runtime 向后兼容。未来一旦完成上述 destructive maintenance，必须使用包含 migration `067` 和独立 compact timestamp reader 的 runtime，或恢复本次部署前 backup。
- operator action：部署前在 fresh SQLite copy 完成 migration forward/rollback rehearsal；部署脚本继续创建并 `quick_check` predeploy backup。正式三层存储迁移另开停 writer 的维护窗口。

### 从 `v0.1.0` 之后的开发版本升级

- 后端启动仍通过现有 `schema_migrations` 做 forward-only migration；没有通用 down migration。
- 正式升级前必须按 [`0070-db-migration-rehearsal-gate.md`](../architecture/xuanwu/0070-db-migration-rehearsal-gate.md) 对 fresh SQLite backup copy 执行 `migration-preflight`、`migration-forward` 和 `migration-rollback` rehearsal，并按 [`backup-restore.md`](../backup-restore.md) 完成隔离 import/restore。
- `runner.db` 仍为 authority；Work/Run/Evidence/Handoff、Issue/Session/Guardian/Supervisor 沿用既有模型，不增加 release 专用状态表或第二 truth source。
- 兼容、双写和双读期限均为 **0**：本 issue 不做 storage cutover。任何未来 schema/table 删除必须单独经过 P11/G7 destructive gate，不能由 updater 或 changelog 授权。

每个后续版本必须在此追加：新增 migration ID、最低可回滚 binary、需要的 operator action、配置默认值变化以及 restore-tested backup ref 要求。没有 migration 时明确写 “none”。

## 5. 回滚

### 5.1 数据仍兼容旧 binary

先阅读目标版本 migration note 并确认没有不可逆 schema/数据变更，再执行：

```bash
xuanwu-update rollback \
  --snapshot latest \
  --apply \
  --actor oncall-operator \
  --actor-kind user \
  --audit-ref 'incident:2026-07-18-001' \
  --reason 'rollback after failed health verification' \
  --backup-ref 'backup-manifest:sha256:<digest>' \
  --confirm-data-compatible
```

该命令停止 daemon、原子恢复上一组 release-owned files、重新启动并等待 `/health`，同时为当前版本创建 roll-forward snapshot。它不修改 `runner.db`、token、logs、uploads 或 artifacts。

### 5.2 migration 后的数据不兼容旧 binary

不要直接启动旧 binary。按以下顺序处理：

1. `xuanwu-daemon stop`，冻结所有 writer。
2. 保留故障现场和当前 `runner.db` 的只读副本；记录 digest、incident 和审批引用。
3. 用升级前经过 restore rehearsal 的 backup 导入到**新的隔离 state dir**，验证 `quick_check=ok`、authority 计数和受影响 Golden Journey。
4. 使用 `XUANWU_VERSION=<old-tag>` 安装旧版本，并让 service 指向隔离 restore；不要覆盖原 live state。
5. 健康、版本、Golden Journey 和 secret resolution 全部通过后，按独立 change record 切换 service。失败则切回原 state/binary，不能在两套 state 间双写。

完整 backup/import 命令见 [`docs/backup-restore.md`](../backup-restore.md)。数据库 restore 是单独的 destructive change，必须由非 LLM operator 审批；release updater 不具备这项权限。

## 6. 灾备与巡检

- 每日：`xuanwu-daemon status`、`xuanwu-daemon doctor`，检查 `release-upgrade.log` 和 daemon lifecycle log 的 failed 记录。
- 每周：生成加密 backup，验证 manifest/checksum，并在隔离目录执行 import + `PRAGMA quick_check`。
- 每次升级前：fresh backup copy migration rehearsal；保留 backup digest、release snapshot、GitHub Actions run、attestation verification 和 Golden Journey summary。
- 每次升级后：核对 `xuanwu --version`、`/api/system/status` 的 frontend/backend/build stamp 一致，再执行相关 Golden Journey。
- 恢复演练失败、版本不一致、attestation 无法验证、没有可用 rollback snapshot 或没有 restore-tested backup 时，停止升级并升级为 Attention/incident，不得以 LLM 判断绕过门禁。
