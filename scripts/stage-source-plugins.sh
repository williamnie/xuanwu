#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:?source plugin destination is required}"
mkdir -p "$(dirname "$target")"
staged="$(mktemp -d "$(dirname "$target")/.source-plugins-stage.XXXXXX")"
trap 'rm -rf "$staged"' EXIT

# 来源插件是独立 Bun 脚本，发布时保留运行文件，不携带测试。
for source in "$ROOT_DIR"/backend-ts/plugins/*; do
  [ -f "$source/manifest.json" ] || continue
  mkdir -p "$staged/$(basename "$source")"
  cp -R "$source/." "$staged/$(basename "$source")/"
done
find "$staged" -type f -name '*.test.ts' -delete
[ -f "$staged/jsonl-file/manifest.json" ] || { echo 'missing official source plugins' >&2; exit 1; }
rm -rf "$target"
mv "$staged" "$target"
