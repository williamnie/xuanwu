#!/usr/bin/env bash
# 默认只生成 build/玄武.app.zip。运行和安装都更新“应用程序”里的同一份玄武。
# 用法：desktop/pet/build-mac.sh [--run|--install|--install-only]
#   XUANWU_PAIR='…' desktop/pet/build-mac.sh --install   装进“应用程序”并配上新玄武；以后双击就开，更新时不用再带 XUANWU_PAIR
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  ""|--run|--install|--install-only) ;;
  *) echo "用法：$0 [--run|--install|--install-only]" >&2; exit 2 ;;
esac
BIN="xuanwu-pet"
export GOTOOLCHAIN="${GOTOOLCHAIN:-auto}"

bun workspace/build.ts
BUILD_DIR=$(mktemp -d "${TMPDIR:-/tmp}/xuanwu-build.XXXXXX")
trap 'rm -rf "$BUILD_DIR"' EXIT
APP="$BUILD_DIR/玄武.app"
mkdir "$BUILD_DIR/AppIcon.iconset"
swift workspace/icon.swift ../../docs/design/mobile-app/brand/icon-store-512.png "$BUILD_DIR/AppIcon.iconset"
iconutil -c icns -o "$BUILD_DIR/AppIcon.icns" "$BUILD_DIR/AppIcon.iconset"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BUILD_DIR/AppIcon.icns" "$APP/Contents/Resources/"
go build -trimpath -ldflags "-s -w" -o "$APP/Contents/MacOS/$BIN" .

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>玄武</string>
  <key>CFBundleDisplayName</key><string>玄武</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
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
codesign --verify --deep --strict "$APP"

if [[ -z "${1:-}" ]]; then
  mkdir -p build
  ditto -c -k --sequesterRsrc --keepParent "$APP" "$BUILD_DIR/玄武.app.zip"
  mv "$BUILD_DIR/玄武.app.zip" build/玄武.app.zip
  echo "built $(pwd)/build/玄武.app.zip"
  exit 0
fi
if [[ "$1" == "--install-only" ]]; then
  if pgrep -x "$BIN" >/dev/null; then echo "请先退出玄武桌面端再更新" >&2; exit 1; fi
else
  # 旧进程不一定理会 SIGTERM；不等它退出，open 只会把旧的那只唤到前台。
  pkill -x "$BIN" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x "$BIN" >/dev/null || break; sleep 0.3; done
  pkill -9 -x "$BIN" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pgrep -x "$BIN" >/dev/null || break; sleep 0.3; done
fi

APP=$(swift workspace/install.swift "$APP" /Applications "$HOME/Applications")
codesign --verify --deep --strict "$APP"
echo "installed $APP"
if [[ "$1" == "--install-only" ]]; then exit 0; fi

if [[ "$1" == "--install" ]]; then
  # 原来配的是老玄武的话，那份配对挪到一边，不删。
  old="$HOME/Library/Application Support/xuanwu-pet/device.json"
  if [[ -n "${XUANWU_PAIR:-}" && -f "$old" ]] && ! grep -Eq '"paired": *true' "$old"; then mv "$old" "$old.old-xuanwu"; echo "老玄武的配对挪到了 $old.old-xuanwu"; fi
fi
given=()
[[ -z "${XUANWU_PAIR:-}" ]] || given=(--env "XUANWU_PAIR=$XUANWU_PAIR")
# 旧进程刚退出时 LaunchServices 偶尔返回 -600，稍等重试一次。
open ${given[@]+"${given[@]}"} "$APP" || { sleep 1; open ${given[@]+"${given[@]}"} "$APP"; }
echo "started"
