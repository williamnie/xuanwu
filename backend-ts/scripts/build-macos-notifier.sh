#!/usr/bin/env bash
# 打出 macOS 通知程序 <目标目录>/Xuanwu.app。只能在装了 Swift 的 Mac 上构建；缺工具时跳过，玄武照常可用，只是不能弹电脑通知。
set -euo pipefail

target="${1:?notifier destination is required}"
identity="${2:-}"
BACKEND_TS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_dir="$BACKEND_TS_DIR/native/macos-notifier"
icon="$BACKEND_TS_DIR/../docs/design/mobile-app/brand/icon-store-512.png"

# 不留旧版：打不出来就没有，设置页会说明原因。
rm -rf "$target"
[ "$(uname -s)" = "Darwin" ] || exit 0
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "[bun-build] macos notifier: skipped (Swift not found; run xcode-select --install)" >&2
  exit 0
fi

mkdir -p "$(dirname "$target")"
staged="$(mktemp -d "$(dirname "$target")/.notifier-stage.XXXXXX")"
work="$(mktemp -d)"
trap 'rm -rf "$staged" "$work"' EXIT
contents="$staged/Xuanwu.app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources/en.lproj" "$work/AppIcon.iconset"
cp "$source_dir/Info.plist" "$contents/Info.plist"
cp -R "$source_dir/zh-Hans.lproj" "$contents/Resources/"
printf '"CFBundleDisplayName" = "Xuanwu";\n"CFBundleName" = "Xuanwu";\n' > "$contents/Resources/en.lproj/InfoPlist.strings"
for size in 16 32 128 256; do
  sips -z "$size" "$size" "$icon" --out "$work/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$icon" --out "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/AppIcon.iconset" -o "$contents/Resources/AppIcon.icns"
xcrun swiftc -O -target "$(uname -m)-apple-macos12.0" -o "$contents/MacOS/xuanwu-notifier" "$source_dir/main.swift"
# 通知权限认签名过的应用；没有证书时用本机临时签名。
codesign --force --sign "${identity:--}" --timestamp=none "$staged/Xuanwu.app"
codesign --verify --strict "$staged/Xuanwu.app"
mv "$staged" "$target"
echo "[bun-build] macos notifier: $target/Xuanwu.app"
