# 代装新玄武 / Install Xuanwu for someone

[中文说明和试用截图](../README.zh-CN.md) · [English guide and trial screenshots](../README.md)

玄武在用户的电脑上记事、提醒、派代码活并检查结果。可用虚构例子「阿岚说星桥导出重复，先查原因」介绍。不要操作真实项目、停已有服务或替用户输入凭据。交接时分别报告启动、模型回复和设备实测结果。

Xuanwu tracks requests, schedules reminders, delegates coding work and checks results on the user’s computer. Use a fictional example like “Lan saw duplicate Starbridge exports. Find out why.” Leave real projects, existing services and private credentials alone. Report startup, model replies and device checks separately.

## 从远端源码安装并隔离试跑 / Install the public source in an isolated directory

可下载的是 `feat/matter-session` 分支的 `916afc4e`。下方按完整提交号下载，默认分支 `main` 和发布包 `v0.4.5` 仍是老玄武。
截图来自本地新版试用模式。首次引导、集中在「设置」里的选项、日报和新版发布包安装器都晚于这个远端提交。

在 macOS 或 Linux 上准备 Bun、curl 和 tar。Linux 还需要可用的 Bubblewrap（`bwrap`）。这份源码和本地新版发布包都要通过命令隔离检查，才能保存模型密钥或发起 ChatGPT 登录。若「设备」里提示「凭据没藏住」，先修好隔离，再重启测试实例。

**终端一**和**终端二**都从同一个新建的空临时目录开始。确认 13570 和 13572 空闲。整段复制，命令会在当前目录新建私有的 `xuanwu-test`，已有同名目录时停止。用临时 HOME 和独立数据目录启动真实功能，别接真实账号或派活。

The commands pin the full revision of `916afc4e` on `feat/matter-session`. The default branch `main` and release `v0.4.5` still contain the old Xuanwu.
The trial screenshots show a newer local build. First-run setup, the unified Settings page, daily reports and the new release installer all came after the pinned revision.

Use macOS or Linux with Bun, curl and tar. Linux also needs working Bubblewrap (`bwrap`). Both the source hub and the newer local release build must pass the command isolation check before saving model keys or starting ChatGPT sign-in. If Devices shows 凭据没藏住, fix isolation and restart the test instance.

Start **both terminals in the same new, empty temporary directory**. Check that ports 13570 and 13572 are free. Copy each block in full. The first creates a private `xuanwu-test` directory and stops if it already exists. This runs real functionality with a temporary HOME and separate data. Keep real accounts and tasks out of this test.

**终端一**下载、安装并启动中枢。保持它开着。

**Terminal 1** downloads, installs and starts the hub. Leave it running.

```sh
(
  set -eu
  box="$(pwd -P)/xuanwu-test"
  mkdir -m 700 "$box"
  mkdir "$box/home" "$box/src"
  rev=916afc4e835d4c50071fb75702b7a3d9d44f75b3
  curl -q -fsSL "https://codeload.github.com/williamnie/xuanwu/tar.gz/$rev" -o "$box/src.tgz"
  tar -xzf "$box/src.tgz" --strip-components=1 -C "$box/src"
  cd "$box/src/backend-ts"
  env -i HOME="$box/home" PATH="$PATH" bun install --frozen-lockfile --production
  exec env -i HOME="$box/home" PATH="$PATH" bun run src/core/web/main.ts --real --dir "$box/data" --port 13570 --door 13572
)
```

**终端二**等终端一打印测试地址后再取码。打开[测试网页](http://127.0.0.1:13570/)，十分钟内自己填入一次性码。再取码也用这整段，别改用网页显示的简写命令。

**Terminal 2** gets the code after terminal 1 prints the test address. Open the [test page](http://127.0.0.1:13570/) and enter the single-use code yourself within ten minutes. Repeat this whole block for another code. Avoid the shorter command shown by the page.

```sh
(
  set -eu
  box="$(pwd -P)/xuanwu-test"
  test -f "$box/data/xuanwu.db"
  cd "$box/src/backend-ts"
  exec env -i HOME="$box/home" PATH="$PATH" bun run src/core/web/code.ts --dir "$box/data"
)
```

用 `curl -fsS http://127.0.0.1:13570/api/alive` 检查启动，应返回 `{"ok":true}`。不要记录登录码、密钥或配对信息。
在对话右侧点「模型 → 接口密钥 → 自填地址 → 添加」，填可信的本地模拟服务名称、兼容 OpenAI 的接口地址和模型名。无需密钥的服务可留空密钥。点「试问并保存」，把「主脑」「帮手」都选成它，再点「试问并保存」。发一句「星桥测试」，收到模拟回复才算对话验证通过。模拟服务需另备。

测试数据在 `xuanwu-test/data`，临时 HOME 是 `xuanwu-test/home`，源码在 `xuanwu-test/src`。日常使用可在独立的正式环境配置 ChatGPT、模型密钥或已有 Codex 登录。模型调用可能收费。派代码活还需在执行电脑上装好并登录对应工具。

Run `curl -fsS http://127.0.0.1:13570/api/alive` and expect `{"ok":true}`. Keep codes, keys and pairing details out of logs.
Supply your own trusted local mock model. In the conversation sidebar, open 模型 → 接口密钥 → 自填地址 → 添加. Enter a name, the OpenAI-compatible base URL and model ID. Leave the key blank if the mock needs none. Click 试问并保存, select that model for both 主脑 and 帮手, then click 试问并保存 again. Send “星桥测试” and verify that the mock replies.

Test data lives in `xuanwu-test/data`, the temporary HOME in `xuanwu-test/home` and the source in `xuanwu-test/src`. For everyday use, configure ChatGPT, a model key or an existing Codex login in a separate regular environment. Model calls may cost money. Delegating code also requires a signed-in coding tool on the worker computer.

## 设备和插件 / Devices and plugins

**手机只能在局域网里用。** 在外面要自备 VPN 连回中枢所在的局域网。设备走明文 HTTP，只在可信网络使用，别开放公网。**点击「出码」并通过确认就开始监听，即使还没扫码。** 设备端口默认 3572，试用模式 3573，上面的测试实例为 13572。撤掉最后一个设备和待用码，或等最后一个未用码过期且没有其他设备后，监听才会关闭。

在远端版的对话侧栏点「设备」，本地新版用「设置 → 设备」。选「配手机」或「配桌宠」，起名后点「出码」。首次配对按提示重新取一次登录码。已有配好的手机或桌宠时，在那台设备上确认。

用[手机 App](../mobile/README.md)扫码或粘贴配对串，或在目标电脑上运行网页给出的[桌宠命令](../desktop/pet/README.md)。配对信息只显示一次，十分钟未用即过期。核对设备是否在线，丢失时点「撤掉」。本文未真机验证手机或桌宠。

远端版在对话侧栏点「插件」，本地新版用「设置 → 插件」。拔掉会保留记录。真用时项目、issue 看板和遥控默认开启，钉钉按需接入。日报仅本地新版有，默认开启。

### 老玄武的钉钉能接上什么

以 `--real` 启动或使用新版发布包时，中枢只在当前 HOME 的 `~/Library/Application Support/xuanwu-bun-live/state/runner.db` 查找旧库。库可读、表结构兼容且设置能解析时，沿用旧钉钉设置，新端已填的值优先。临时 HOME 不会读取原账号的旧库。
先停掉旧端，再手动接上钉钉。若本机 3008 的健康检查仍有响应，新端会拒绝开启。还要有可用的 `dws` 登录和本人的 `openDingTalkId`。
首次接上时，插件从旧库接续已知会话和最后收信时间，尝试补收中断期间的消息。旧库的 `inbox_chats` 和 `inbox_people` 表中，非空的 `tier_override` 分别决定会话和联系人的收信规则。各项规则只导入一次，早期只接过会话的会补导规则。不会整库搬迁、复制全部消息或持续同步旧设置。

**The phone is LAN-only.** Away from home, use your own VPN back to the hub's LAN. Devices use plain HTTP. Stay on trusted networks and keep ports private. **Clicking 出码 and confirming opens the listener immediately, even before anyone scans the code.** The device port defaults to 3572, or 3573 in trial mode. The test above uses 13572. The listener closes once all devices and pending codes are revoked or the last unused code expires with no other devices left.

Open Devices (设备) in the remote revision's conversation sidebar, or 设置 → 设备 in the local build. Choose 配手机 or 配桌宠, name it and select 出码. For the first device, generate a fresh sign-in code when prompted. If you already have a paired phone or pet, approve there.

Scan or paste the pairing string in the [phone app](../mobile/README.md), or run the displayed [pet command](../desktop/pet/README.md) on the target computer. Pairing details appear once and expire after ten minutes if unused. Verify online status and revoke lost devices with 撤掉. Phone and pet pairing have not been verified on physical devices for this guide.

Open Plugins (插件) in the remote revision's conversation sidebar, or 设置 → 插件 in the local build. Disconnecting preserves records. In real mode, Projects, Issue board and Remote control are on by default. DingTalk is opt-in. Daily report is available only in the newer local build and defaults to on.

### What carries over from DingTalk

When started with `--real` or from the newer release package, the hub looks for the old database only at `~/Library/Application Support/xuanwu-bun-live/state/runner.db` under the active HOME. It inherits readable, compatible DingTalk settings if they parse. Values already set on the new hub win. The temporary HOME cannot pick up the usual account's database.
Stop the old hub before enabling DingTalk manually. The new hub refuses to enable it if the local health check on port 3008 still responds. You also need a working `dws` login and your own `openDingTalkId`.
On first connection, the plugin picks up known chats and the last message timestamp, then tries to fill gaps. It imports nonempty `tier_override` values from `inbox_chats` and `inbox_people` for chat and contact rules where available. This runs once, including for earlier installations that imported only the chats. This excludes full database migration, a complete message archive and ongoing synchronization of old settings.

## 数据、升级和卸载 / Data, upgrades and removal

中枢默认用 `~/.xuanwu/core-home/`，试用数据在 `~/.xuanwu/core-lab/`，干活端在 `~/.xuanwu/core-node/`。日常[备份](../backend-ts/src/core/backup/README.md)在 `~/.xuanwu/backups/core/`，每个中枢数据目录留最近 7 份，不含代码仓库、模型登录和配对。

**源码**按 Ctrl+C 停止，无自启。升级先停机备份，再用新版源码安装依赖，沿用原来的 HOME 和数据目录。上面的下载命令固定版本，重复运行不会升级。卸载时停止进程，按需移走源码。整个测试目录包含数据和备份，清理前先确认不再需要。

### 仅本地新版支持的发布包安装器

下述新版流程使用本地提交 `dd212a80` 中的 `scripts/install-release.sh`。**不要在下载的 `916afc4e` 或 `main` 上运行发布包安装命令**，其中的同名脚本会走旧版流程。必须同时具备新版脚本和标有 `storage_compatibility` 为 `core-home` 的[最新发布清单](https://github.com/williamnie/xuanwu/releases/latest/download/release.json)。`v0.4.5` 不满足条件。

支持 macOS 和 Linux 的 ARM64、x86_64，需要 Bash、curl、tar、awk、sha256sum 或 shasum，以及 launchd 或 systemd 用户服务。Linux 发布包同样需要可用的 `bwrap` 才能保存模型密钥或登录 ChatGPT。
满足条件并获准切换后，才可从新版源码根目录用 `bash scripts/install-release.sh hub` 安装或升级常驻服务。它使用当前用户的正式 HOME 和网页端口 3570，与上面的测试无关。让用户自己在正式环境取码。

- 确认切换会停用旧服务和自启。旧数据原地保留，钉钉接续条件见上文，设备要重配。
- 升级前停服，上一版程序、服务配置和完整数据留在 `~/.xuanwu/core-release/previous/`，可能含密钥。启动失败时检查自动回退结果。
- 卸载用 `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`，保留数据和备份。
- 有切换记录且要恢复老服务时，先断开新玄武的钉钉，直接用 `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` 代替卸载。

The hub defaults to `~/.xuanwu/core-home/`, trial mode to `~/.xuanwu/core-lab/` and workers to `~/.xuanwu/core-node/`. Daily [backups](../backend-ts/src/core/backup/README.md) in `~/.xuanwu/backups/core/` retain the latest seven per hub data directory. They exclude repositories, model logins and pairings.

**Source** — Press Ctrl+C to stop. No service is registered. Before upgrading, stop the hub and back up. Install dependencies in the new source and reuse the same HOME and data directory. Repeating the pinned download will not upgrade it. To uninstall, stop the process and remove the source if appropriate. The test directory also contains data and backups. Check before deleting it.

### Release installer available only in the newer local build

The following workflow requires the new `scripts/install-release.sh` found in local commit `dd212a80`. **Do not run release installation commands on the downloaded `916afc4e` or `main`**. Their scripts with the same name use the old workflow. You need both the updated script and a [latest release manifest](https://github.com/williamnie/xuanwu/releases/latest/download/release.json) with `storage_compatibility` set to `core-home`. Release `v0.4.5` fails that check.

Supported systems are macOS and Linux on ARM64 and x86_64 with Bash, curl, tar, awk, either sha256sum or shasum, and launchd or a systemd user service. The Linux package also requires working `bwrap` to save model keys or sign in to ChatGPT.
Only after both checks and permission to switch, run `bash scripts/install-release.sh hub` at the newer source root to install or upgrade the background service. It uses the current user's regular HOME and web port 3570, separate from the test above. Have the user obtain the code privately in that environment.

- Confirming the switch stops old services and disables their autostart. Old data stays in place. See the DingTalk conditions above and pair devices again.
- Upgrades stop the service and save the previous program, service configuration and full data in `~/.xuanwu/core-release/previous/`. This copy may contain secrets. If startup fails, check the rollback result.
- Remove the release with `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`. Data and backups remain.
- To restore old services when a switch record exists, disconnect DingTalk in the new hub and run `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` instead of uninstalling.
