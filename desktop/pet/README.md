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

GNOME Wayland 下窗口不能置顶、不能由程序定位置；用 `GDK_BACKEND=x11` 走 XWayland 时 GNOME 会保持置顶。还没在 Linux 上验证。
