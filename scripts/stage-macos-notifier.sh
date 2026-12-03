#!/usr/bin/env bash
# 把仓库里编好的 macOS 通知程序放到 <目标目录>/Xuanwu.app。只复制，不需要 Mac 或 Swift。
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:?notifier destination is required}"
source="$ROOT_DIR/backend-ts/native/macos-notifier/prebuilt/Xuanwu.app"

[ -x "$source/Contents/MacOS/xuanwu-notifier" ] || {
  echo "missing macOS notifier: run backend-ts/scripts/build-macos-notifier.sh on a Mac and commit the result" >&2
  exit 1
}
rm -rf "$target"
mkdir -p "$target"
cp -R "$source" "$target/"
