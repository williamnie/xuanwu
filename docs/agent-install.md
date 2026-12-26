# 代装新玄武 / Install Xuanwu for someone

[中文说明和试用截图](../README.zh-CN.md) · [English guide and trial screenshots](../README.md)

## 中文

玄武的中枢在用户自己的电脑上记事、提醒、派代码活和检查结果。网页、手机和桌宠共用一段对话。
可以用虚构例子介绍它。「阿岚说星桥导出的订单有重复，先查原因，不改代码。」不要为验收安装去操作用户的项目。

### 先核对环境

- 从仓库根目录开始。用普通用户账号，确认是 macOS 或 Linux。先看有没有已装的中枢，确认 3570 没被占用。若已有服务，先说明现状，不要擅自停掉、覆盖或切换。
- 下面两种方式选一种。源码方式需要 Bun，退出进程就停。发布包方式会注册用户级自启服务，先征得用户同意。不要跳过校验、修改终端启动文件或顺带装其他工具。
- 让用户本人取码、登录、扫码或运行配对命令，不要把这些内容放进聊天、日志或截图。

### 方式一 · 当前源码

确认有[中枢入口](../backend-ts/src/core/web/main.ts)。Linux 上检查是否装有 Bubblewrap（`bwrap`），缺少命令隔离会影响登录和密钥设置。在仓库根目录启动，保持终端打开。

```sh
cd backend-ts
bun install --frozen-lockfile --production
bun run src/core/web/main.ts --real
```

让用户另开终端，在仓库根目录运行 `bun run backend-ts/src/core/web/code.ts`。
只想试用时，在 `backend-ts` 改用 `bun run src/core/web/main.ts`。试用数据放在 `~/.xuanwu/core-lab/`，不用登录码，对外动作是模拟的，模型调用仍可能收费。

### 方式二 · 新版发布包

只支持 ARM64 和 x86_64，需 Bash、curl、tar、awk、sha256sum 或 shasum，以及 launchd 或 systemd 用户服务。
查看[最新发布清单](https://github.com/williamnie/xuanwu/releases/latest/download/release.json)。仅当 `storage_compatibility` 为 `core-home` 时，从这份源码的根目录运行下列命令。否则选方式一。

```sh
bash scripts/install-release.sh hub
```

切换提示意味着要停掉老服务和自启。旧数据保留，不自动导入，设备要重配。让用户决定是否切换。
成功后让用户运行 `~/.xuanwu/core-release/app/xuanwu code`。

### 验收和交接

1. 在中枢上运行 `curl -fsS http://127.0.0.1:3570/api/alive`，应返回 `{"ok":true}`。打开[本机网页](http://127.0.0.1:3570/)。独立测试用临时 HOME，源码启动可加 `--port 13570 --door 13572`，检查和网页地址也换成 13570。
2. 登录码一次有效，十分钟过期。让用户在网页里选 ChatGPT 登录、接口密钥或沿用 Codex，试问成功后再配设备、确认项目和选插件。只打开网页时，汇报「中枢已启动，模型待接入」。
3. 「设置 → 设备」里点「配手机」或「配桌宠」，起名、出码。首次重新取登录码，之后可用已有设备确认。十分钟内用[手机 App](../mobile/README.md) 扫码或粘贴配对串，或在目标电脑运行网页给出的[桌宠命令](../desktop/pet/README.md)。确认设备在线，丢失时点「撤掉」。
4. 手机只能在局域网里用，在外面要自备 VPN 连回该局域网。设备走明文 HTTP，默认端口为 3572（试用时为 3573），限可信网络，别开放公网。本文未真机验证手机或桌宠。交接时分开说明哪些设备实际连过。
5. 「设置 → 插件」里默认接上项目、issue 看板、日报和遥控。钉钉需另行登录 `dws`，按提示填写本人 `openDingTalkId`。派活前确认执行电脑上已有可用的代码工具。

### 数据、升级和卸载

- 中枢数据在 `~/.xuanwu/core-home/`，干活端在 `~/.xuanwu/core-node/`。日常[备份](../backend-ts/src/core/backup/README.md)在 `~/.xuanwu/backups/core/`，每个中枢数据目录留最近 7 份，不含代码仓库、模型登录和配对。
- 前台源码用 Ctrl+C 停止。升级先备份，换新版源码重跑方式一。卸载时停止进程即可，保留用户的源码和数据。
- 发布包升级先核对清单，再重跑方式二。上一版程序、服务配置和完整数据在 `~/.xuanwu/core-release/previous/`，可能含密钥。若启动失败，检查自动回退结果。
- 卸载发布包用 `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`，数据和备份保留。
- 若要恢复安装时停掉的老服务，先断开新玄武的钉钉，直接用 `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` 代替卸载。需要有切换记录。

## English

The hub runs on the user's computer. It tracks requests, schedules reminders, delegates coding work and checks results. The web page, phone and desktop pet share one conversation.
Use a fictional example such as “Lan found duplicate orders in the Starbridge export. Find the cause and leave the code alone.” Keep the user's projects out of the installation test.

### Check first

- Start at the repository root as a regular macOS or Linux user. Check for an existing hub and make sure port 3570 is free. Report any existing service before stopping, replacing or switching it, and get permission first.
- Pick one method. Source needs Bun and runs in the foreground. A release registers a user service at login, so get consent first. Keep verification enabled, leave shell startup files alone and avoid unrelated installs.
- Have the user generate codes, sign in, scan the QR code or run the pairing command privately on their own machine. Keep codes, keys and pairing details out of chat, logs and screenshots.

### Option 1 · Current source

Check for the [hub entry point](../backend-ts/src/core/web/main.ts). On Linux, check for Bubblewrap (`bwrap`). Without command isolation, sign-in and key setup can be blocked. Start at the repository root and leave the terminal open.

```sh
cd backend-ts
bun install --frozen-lockfile --production
bun run src/core/web/main.ts --real
```

Have the user run `bun run backend-ts/src/core/web/code.ts` in a second terminal at the repository root.
For a trial, run `bun run src/core/web/main.ts` in `backend-ts` instead. Trial data lives in `~/.xuanwu/core-lab/`. There is no browser code. External actions are simulated and model calls may still incur charges.

### Option 2 · New release package

Supported architectures are ARM64 and x86_64. Check for Bash, curl, tar, awk, either sha256sum or shasum, and launchd or a systemd user service.
Read the [latest release manifest](https://github.com/williamnie/xuanwu/releases/latest/download/release.json). Run the following from this checkout's root only when `storage_compatibility` is `core-home`. Otherwise use option 1.

```sh
bash scripts/install-release.sh hub
```

A switch prompt means the installer will stop the old services and disable their autostart. Old data stays in place without automatic import. Devices need pairing again. Let the user decide whether to switch.
After success, have them run `~/.xuanwu/core-release/app/xuanwu code`.

### Verify and hand over

1. Run `curl -fsS http://127.0.0.1:3570/api/alive` on the hub. Expect `{"ok":true}`. Open the [local page](http://127.0.0.1:3570/). For an isolated test, use a temporary HOME, append `--port 13570 --door 13572` to the source start command and use 13570 for both checks.
2. The sign-in code works once for ten minutes. Have the user choose ChatGPT, an API key or their Codex login. After the model replies, proceed to devices, projects and plugins. If only the page loads, report “Hub running, model setup pending.”
3. Under Settings → Devices (设置 → 设备), choose 配手机 or 配桌宠, enter a name and click 出码. Generate a fresh sign-in code for the first device. Later, approve on a paired device. Within ten minutes, scan or paste the pairing string in the [phone app](../mobile/README.md), or run the displayed [pet command](../desktop/pet/README.md) on the target computer. Verify online status. Revoke lost devices with 撤掉.
4. The phone is LAN-only. Away from home, the user must supply a VPN back to the LAN. Devices use plain HTTP, normally on port 3572 (3573 in trial mode). Stay on trusted networks and keep ports private. We have not tested phone or pet pairing on physical devices for this guide. Report separately which devices you connected.
5. Under Settings → Plugins (设置 → 插件), Projects, Issue board, Daily report and Remote control are enabled by default. DingTalk needs a separate `dws` login and the user's own `openDingTalkId` when prompted. Check the worker computer for a usable coding tool before delegation.

### Data, upgrades and removal

- Hub data lives in `~/.xuanwu/core-home/` and worker data in `~/.xuanwu/core-node/`. Daily [backups](../backend-ts/src/core/backup/README.md) in `~/.xuanwu/backups/core/` retain the latest seven per hub data directory. They exclude repositories, model logins and pairings.
- Stop the foreground process with Ctrl+C. To upgrade, back up, switch to the newer source and repeat option 1. To uninstall, stop the process and leave the user's source and data intact.
- To upgrade a release, recheck the manifest and repeat option 2. The previous program, service configuration and full data copy in `~/.xuanwu/core-release/previous/` may contain secrets. If startup fails, verify the rollback outcome.
- Remove a release with `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`. This retains data and backups.
- To restore old services stopped during installation, disconnect DingTalk in the new hub first and run `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` instead of uninstalling. This requires the switch record.
