#!/usr/bin/env bash
# 在 Mac 上编译玄武桌宠并打成 build/玄武.app（不占 Dock，只在菜单栏有图标），本机临时签名。
# 用法：desktop/pet/build-mac.sh [--run]
set -euo pipefail
cd "$(dirname "$0")"

APP="build/玄武.app"
BIN="xuanwu-pet"
export GOTOOLCHAIN="${GOTOOLCHAIN:-auto}"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
go build -trimpath -ldflags "-s -w" -o "$APP/Contents/MacOS/$BIN" .

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>玄武</string>
  <key>CFBundleDisplayName</key><string>玄武</string>
  <key>CFBundleIdentifier</key><string>dev.xuanwu.pet</string>
  <key>CFBundleExecutable</key><string>$BIN</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>$(git rev-parse --short HEAD 2>/dev/null || echo dev)</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

touch "$APP/Contents/Resources/notices-v1"
codesign --force --deep --sign - "$APP" >/dev/null
echo "built $(pwd)/$APP"

if [[ "${1:-}" == "--run" ]]; then
  # 旧进程不一定理会 SIGTERM；不等它退出，open 只会把旧的那只唤到前台。
  pkill -x "$BIN" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x "$BIN" >/dev/null || break; sleep 0.3; done
  pkill -9 -x "$BIN" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x "$BIN" >/dev/null || break; sleep 0.3; done
  # 旧进程刚退出时 LaunchServices 偶尔返回 -600，稍等重试一次。
  open "$APP" || { sleep 1; open "$APP"; }
  echo "started"
fi
