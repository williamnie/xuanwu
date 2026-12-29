# 玄武 Xuanwu

[English](README.md) · [让代码助手代装](docs/agent-install.md) · [Apache 2.0 许可证](LICENSE)

玄武是跑在你自己电脑上的个人助手。这台电脑叫**中枢**，负责记住交代、安排提醒、把代码任务派给 Codex 或 Claude，再对照你的要求检查结果。网页、手机和桌宠共用一段对话。离开电脑时，中枢要保持开机、联网。

## 从一句话开始

> 阿岚说「星桥」导出的订单有重复。帮我查一下原因，先别改代码。

玄武追问复现步骤。你补充「翻到第二页再导出，第一页最后一条就出现了两次。修好后提醒我找阿岚复测」。

在右边的「在办」里，查原因和提醒复测分成两件事。等你决定修，再把修复任务放到看板的「排队」栏，写清验收标准，例如「导出行数与筛选结果一致，每个订单号只出现一次」。

人名和项目都是虚构的。两张截图来自试用模式，用模拟模型演示，没有操作真实项目。

![试用对话，左侧是复现步骤和复测清单，右侧是两件待办](docs/assets/core-trial-chat.png)

## 从远端源码安装并隔离试跑

可下载的是 `feat/matter-session` 分支的 `916afc4e`。下方按完整提交号下载，默认分支 `main` 和发布包 `v0.4.5` 仍是老玄武。
截图来自本地新版试用模式。首次引导、集中在「设置」里的选项、日报和新版发布包安装器都晚于这个远端提交。

在 macOS 或 Linux 上准备 Bun、curl 和 tar。Linux 还需要可用的 Bubblewrap（`bwrap`）。这份源码和本地新版发布包都要通过命令隔离检查，才能保存模型密钥或发起 ChatGPT 登录。若「设备」里提示「凭据没藏住」，先修好隔离，再重启测试实例。

**终端一**和**终端二**都从同一个新建的空临时目录开始。确认 13570 和 13572 空闲。整段复制，命令会在当前目录新建私有的 `xuanwu-test`，已有同名目录时停止。用临时 HOME 和独立数据目录启动真实功能，别接真实账号或派活。

**终端一**下载、安装并启动中枢。保持它开着。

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

## 接手机和桌宠

**手机只能在局域网里用。** 在外面要自备 VPN 连回中枢所在的局域网。设备走明文 HTTP，只在可信网络使用，别开放公网。**点击「出码」并通过确认就开始监听，即使还没扫码。** 设备端口默认 3572，试用模式 3573，上面的测试实例为 13572。撤掉最后一个设备和待用码，或等最后一个未用码过期且没有其他设备后，监听才会关闭。

1. 在远端版的对话侧栏点「设备」，本地新版用「设置 → 设备」。选「配手机」或「配桌宠」，起名后点「出码」。首次配对按提示重新取一次登录码。已有配好的手机或桌宠时，在那台设备上确认。
2. **手机**用玄武 App 扫码或粘贴配对串。可按 [Android 构建说明](mobile/README.md)中「新玄武」一节用 Flutter 构建可并排安装的版本。演示模式不联网。
3. **桌宠**按网页给出的命令操作。Mac 需要 Go，在仓库根目录运行，安装时会关闭原来的桌宠。Linux 先按[桌宠说明](desktop/pet/README.md)的 Linux 一节编译并让终端能找到 `xuanwu-pet`，再运行网页给的 Linux 命令。
4. 在「你的设备」里确认已连接。配对信息只显示一次，十分钟内未用就失效。二维码和命令里都有凭据，泄露或设备丢失时点「撤掉」。

真用时，需要点「同意」的操作请在手机或桌宠上确认。倒计时卡片显示后开始倒数，到时就执行，不想做要点「取消」。本次未在真机上验证手机和桌宠配对。

![试用模式下的设备页，可选配手机、桌宠或另一台电脑](docs/assets/core-trial-devices.png)

## 有哪些插件

远端版在对话侧栏点「插件」，本地新版用「设置 → 插件」。拔掉会保留记录。真用时项目、issue 看板和遥控默认开启，钉钉和飞书按需接入。日报仅本地新版有，默认开启。

| 插件 | 能做什么 |
| --- | --- |
| 项目 | 登记各台电脑上的项目，指定默认电脑和代码助手。在对话框输入 `@` 选项目。 |
| issue 看板 | 手动建的任务从「待定」移到「排队」后开工。对话里获准派给代码助手的任务自动上看板，补做及续接记录在原卡。推送和上线由代码助手按本次授权和仓库流程执行，玄武核实结果。 |
| 日报（仅本地新版） | 每晚按项目整理你和玄武做过的事。 |
| 遥控 | 自己开的 Codex、Claude 会话停下来时，在手机或桌宠收提醒、接着回话。需要能检测到该会话。 |
| 钉钉 | 收消息、查历史、起草回复。先装好并登录 `dws`，按提示填本人的 `openDingTalkId`。同一个号别同时接两个中枢。 |
| 飞书（仅本地新版） | 用 `npm install -g @larksuite/cli` 安装，按插件页提示登录本人账号。每分钟拉取一次，私聊和群里 @ 你的消息先分拣，其他群消息留作上下文。能翻历史，文字回复先出确认卡。断线后从上次进度往回多查 5 分钟，最多补最近 24 小时，每种搜索最多 5 页、每页 50 条。暂不支持原生引用、下载或发送图片和文件，也不迁移旧飞书设置。 |

### 老玄武的钉钉能接上什么

以 `--real` 启动或使用新版发布包时，中枢只在当前 HOME 的 `~/Library/Application Support/xuanwu-bun-live/state/runner.db` 查找旧库。库可读、表结构兼容且设置能解析时，沿用旧钉钉设置，新端已填的值优先。临时 HOME 不会读取原账号的旧库。
先停掉旧端，再手动接上钉钉。若本机 3008 的健康检查仍有响应，新端会拒绝开启。还要有可用的 `dws` 登录和本人的 `openDingTalkId`。
首次接上时，插件从旧库接续已知会话和最后收信时间，尝试补收中断期间的消息。旧库的 `inbox_chats` 和 `inbox_people` 表中，非空的 `tier_override` 分别决定会话和联系人的收信规则。各项规则只导入一次，早期只接过会话的会补导规则。不会整库搬迁、复制全部消息或持续同步旧设置。

## 数据和备份

| 默认位置 | 内容 |
| --- | --- |
| `~/.xuanwu/core-home/` | 中枢的对话、待办、插件数据、设置和凭据，主库是 `xuanwu.db`。 |
| `~/.xuanwu/core-lab/` | 源码去掉 `--real` 且不指定 `--dir` 时的试用数据。 |
| `~/.xuanwu/core-node/` | 另配的干活电脑上的数据，包括配对凭据。 |
| `~/.xuanwu/backups/core/` | 真用时每天在本机备份，每个数据目录留最近 7 份。在「设备」里看备份时间。 |

日常备份不含项目源码、模型登录或设备配对。请另存重要文件，妥善保管含私人信息的备份。详见[备份和恢复](backend-ts/src/core/backup/README.md)。

## 升级和卸载

**源码**按 Ctrl+C 停止，无自启。升级先停机备份，再用新版源码安装依赖，沿用原来的 HOME 和数据目录。上面的下载命令固定版本，重复运行不会升级。卸载时停止进程，按需移走源码。整个测试目录包含数据和备份，清理前先确认不再需要。

### 仅本地新版支持的发布包安装器

下述新版流程使用本地提交 `d9b1d0e8` 中的 `scripts/install-release.sh`。**不要在下载的 `916afc4e` 或 `main` 上运行发布包安装命令**，其中的同名脚本会走旧版流程。必须同时具备新版脚本和标有 `storage_compatibility` 为 `core-home` 的[最新发布清单](https://github.com/williamnie/xuanwu/releases/latest/download/release.json)。`v0.4.5` 不满足条件。

支持 macOS 和 Linux 的 ARM64、x86_64，需要 Bash、curl、tar、awk、sha256sum 或 shasum，以及 launchd 或 systemd 用户服务。Linux 发布包同样需要可用的 `bwrap` 才能保存模型密钥或登录 ChatGPT。
满足条件并获准切换后，才可从新版源码根目录用 `bash scripts/install-release.sh hub` 安装或升级常驻服务。它使用当前用户的正式 HOME 和网页端口 3570，与上面的测试无关。让用户自己在正式环境取码。

- 确认切换会停用旧服务和自启。旧数据原地保留，钉钉接续条件见上文，设备要重配。
- 升级前停服，上一版程序、服务配置和完整数据留在 `~/.xuanwu/core-release/previous/`，可能含密钥。启动失败时检查自动回退结果。
- 卸载用 `bash ~/.xuanwu/core-release/app/install-release.sh uninstall`，保留数据和备份。
- 有切换记录且要恢复老服务时，先断开新玄武的钉钉，直接用 `bash ~/.xuanwu/core-release/app/install-release.sh restore-old` 代替卸载。
