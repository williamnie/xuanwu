#!/usr/bin/env bash
# 维护者在 Mac 上运行：编出 macOS 通知程序并放进仓库（native/macos-notifier/prebuilt），随代码提交。
# 平时构建和发布都直接用这一份（scripts/stage-macos-notifier.sh），只有改了通知程序的源码或图标才需要重跑。
# 用临时签名（不带个人证书信息）；文件不变，签名就不变，升级玄武不会换掉通知授权认的那个程序。
set -euo pipefail

BACKEND_TS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source_dir="$BACKEND_TS_DIR/native/macos-notifier"
target="$source_dir/prebuilt"
icon="$BACKEND_TS_DIR/../docs/design/mobile-app/brand/icon-store-512.png"

[ "$(uname -s)" = "Darwin" ] || { echo "[notifier] must be built on macOS" >&2; exit 1; }
xcrun --find swiftc >/dev/null 2>&1 || { echo "[notifier] Swift not found; run xcode-select --install" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
app="$work/Xuanwu.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources/en.lproj" "$work/AppIcon.iconset"
cp "$source_dir/Info.plist" "$contents/Info.plist"
cp -R "$source_dir/zh-Hans.lproj" "$contents/Resources/"
printf '"CFBundleDisplayName" = "Xuanwu";\n"CFBundleName" = "Xuanwu";\n' > "$contents/Resources/en.lproj/InfoPlist.strings"
for size in 16 32 128 256; do
  sips -z "$size" "$size" "$icon" --out "$work/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z "$((size * 2))" "$((size * 2))" "$icon" --out "$work/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$work/AppIcon.iconset" -o "$contents/Resources/AppIcon.icns"
# Apple 芯片和 Intel 合成一份，两个 macOS 发布包共用。
for arch in arm64 x86_64; do
  xcrun swiftc -O -target "$arch-apple-macos12.0" -o "$work/notifier-$arch" "$source_dir/main.swift"
done
xcrun lipo -create "$work/notifier-arm64" "$work/notifier-x86_64" -output "$contents/MacOS/xuanwu-notifier"
xcrun strip -x "$contents/MacOS/xuanwu-notifier"
xattr -cr "$app"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --strict "$app"

rm -rf "$target"
mkdir -p "$target"
cp -R "$app" "$target/"
# 记下是用哪一版源码编的；源码改了没重编时 scripts/macos-notifier.test.mjs 会失败。
(cd "$source_dir" && shasum -a 256 main.swift Info.plist zh-Hans.lproj/InfoPlist.strings ../../../docs/design/mobile-app/brand/icon-store-512.png) > "$target/sources.sha256"
echo "[notifier] built: $target/Xuanwu.app ($(xcrun lipo -archs "$target/Xuanwu.app/Contents/MacOS/xuanwu-notifier"))"
echo "[notifier] commit backend-ts/native/macos-notifier/prebuilt"
