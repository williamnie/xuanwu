# 玄武桌宠

桌面上的玄武：有事冒泡，点「好」或说一句话就交给玄武办，办完再冒一句。设计见 `docs/design/desktop-pet.md`。

- Go + [MyGo](https://github.com/egoist/mygo)（系统 WebView），页面是 `web/` 下的纯 HTML/CSS/JS，编译时内嵌。
- 只用手机 App 的 `/api/app/*` 合约。首次启动在中心所在的电脑上自动配对：读取本机管理令牌，申请一个 App 设备令牌，
  存到 `~/Library/Application Support/xuanwu-pet/device.json`（0600）。在别的电脑上用时设置 `XUANWU_HUB` 和 `XUANWU_AUTH_TOKEN`。
- 连着中心就算「在电脑前」，手机推送自动暂停；键鼠 3 分钟没动就断开，手机照常提醒。

## 运行（Mac）

```sh
desktop/pet/build-mac.sh --run     # 编译、打包成 build/玄武.app 并启动
```

需要 Go 1.27+（`GOTOOLCHAIN=auto` 会自动下载）。菜单栏图标里可以暂停打扰、回到右下角、开机启动、退出；
`⌘⌥Space` 唤出输入框。

## 看样子

不装 Go 也能看界面：在 `web/` 目录起一个静态服务（如 `python3 -m http.server`），浏览器打开 `index.html`，
没有 MyGo 时会进入演示模式，用假数据渲染。

## Linux

```sh
cd desktop/pet && GOTOOLCHAIN=auto go build -o ~/.local/bin/xuanwu-pet .
GDK_BACKEND=x11 XUANWU_HUB=http://<中心地址>:3008 ~/.local/bin/xuanwu-pet
```

运行时需要 WebKitGTK（`libwebkitgtk-6.0`，Ubuntu 默认装了）。GNOME Wayland 下必须走 XWayland（`GDK_BACKEND=x11`），
否则窗口不能置顶、不能由程序定位置。2026-12-09 在 Ubuntu 26.04 GNOME 上验证：配对、连接、透明窗口、贴上沿翻转可用；
全局快捷键要装 desktop entry 才能注册（还没做）；模拟点击（xdotool）在 XWayland 下送不进去，拖动和点击要人手试。

## 配新的玄武（backend-ts/src/core）

在新玄武网页的「设备」里点「配桌宠」，复制对应系统的那条命令，到要放桌宠的电脑上运行：

```sh
XUANWU_PAIR='xuanwu://pair?hub=…&token=…' desktop/pet/build-mac.sh --install   # Mac，在代码目录里
XUANWU_PAIR='xuanwu://pair?hub=…&token=…' xuanwu-pet                          # Linux
```

- 配好以后直接开就行。Mac 上会装进“应用程序”，原来配的老玄武挪成 `device.json.old-xuanwu`，不删。
- 新老两只都要时，另指一个目录：每次都带上同一个 `XUANWU_PET_DIR`，它另存配对、位置和设置。
- 没另指目录、而这里已经配着线上玄武时，会拒绝配对，不会把原来的盖掉。
- 在网页里撤掉以后，它只会提示重新配，不会自己拿管理令牌去连别的中心。
- 倒计时弹窗摆到眼前才开始数，只有「取消」。窗口藏着时不算看见。
- 输入框里打 `@` 弹出能派活的代码 AI，上下选、回车或点一下写进去，Esc 只关名单。只在跟玄武说话时弹；直接回会话、写拒绝原因、改草稿时不弹。
  规则在 `web/mention.js`，跟网页、手机共用一份题面：`bun test desktop/pet`。线上玄武没有这份名单，不弹。
- `--install` 和 `--run` 都会先关掉正在跑的桌宠。

## 系统通知

macOS 和 Linux 的新版中心或节点优先通过当前用户的 Unix socket 把系统通知交给桌宠。同一台电脑的桌宠在线时继续抑制常规系统横幅，隐藏窗口不改变这个规则。桌宠离线后，按已有通知设置发送横幅。可在网页的桌面通知设置中试发，点击通知打开对应的中心页面。

macOS 首次发送时由系统向「玄武」申请通知权限。新版桌宠运行过一次，或装在用户或系统的 Applications 目录后，节点可以在发通知时后台启动它。只安装节点的 Mac 继续使用随包的 Swift 通知程序。Linux 桌宠通过桌面会话的 D-Bus 发通知，退出桌宠后节点继续使用 gdbus 或 notify-send。
