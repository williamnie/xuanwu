#!/usr/bin/env bash
set -euo pipefail

BACKEND_TS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT_DIR="$(cd "$BACKEND_TS_DIR/.." && pwd)"
OUTFILE="${XUANWU_BINARY:-$ROOT_DIR/dist/xuanwu}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[bun-build] missing required command: $1" >&2
    exit 1
  fi
}

is_darwin() {
  [ "$(uname -s)" = "Darwin" ]
}

resolve_codesign_identity() {
  local configured="${XUANWU_CODESIGN_IDENTITY:-auto}"
  if [ "$configured" = "none" ] || [ "$configured" = "skip" ] || [ "$configured" = "0" ]; then
    return 0
  fi
  if [ "$configured" != "auto" ] && [ -n "$configured" ]; then
    printf '%s' "$configured"
    return 0
  fi
  is_darwin || return 0
  command -v security >/dev/null 2>&1 || return 0
  security find-identity -v -p codesigning 2>/dev/null \
    | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' \
    | head -n 1
}

sign_binary_if_possible() {
  local identity identifier
  identity="$(resolve_codesign_identity)"
  if [ -z "$identity" ]; then
    echo "[bun-build] codesign: skipped (set XUANWU_CODESIGN_IDENTITY to sign this binary)"
    return
  fi
  identifier="${XUANWU_CODESIGN_IDENTIFIER:-com.xiaobei.xuanwu}"
  echo "[bun-build] codesign identity: $identity"
  echo "[bun-build] codesign identifier: $identifier"
  codesign --force --sign "$identity" --identifier "$identifier" --timestamp=none "$OUTFILE"
  codesign -dv --verbose=2 "$OUTFILE" 2>&1 \
    | awk '/^(Identifier|TeamIdentifier|Authority|Signature)=/ { print "[bun-build] " $0 }'
}

resolve_version() {
  "$ROOT_DIR/scripts/resolve-version.sh"
}

normalize_output_path() {
  local path="$1"
  local dir base
  dir="$(dirname "$path")"
  base="$(basename "$path")"
  mkdir -p "$dir"
  printf '%s/%s' "$(cd "$dir" && pwd -P)" "$base"
}

stage_claude_sdk_executable() {
  local package_suffix source target_dir staged target
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) package_suffix="darwin-arm64" ;;
    Darwin-x86_64) package_suffix="darwin-x64" ;;
    Linux-aarch64|Linux-arm64) package_suffix="linux-arm64" ;;
    Linux-x86_64) package_suffix="linux-x64" ;;
    *) echo "[bun-build] unsupported Claude SDK native target: $(uname -s)-$(uname -m)" >&2; exit 1 ;;
  esac
  source="$BACKEND_TS_DIR/node_modules/@anthropic-ai/claude-agent-sdk-$package_suffix/claude"
  [ -f "$source" ] || {
    echo "[bun-build] missing Claude Agent SDK native executable: $source" >&2
    exit 1
  }
  target="$OUTFILE.claude-agent-sdk"
  target_dir="$(dirname "$target")"
  staged="$(mktemp "$target_dir/.claude-agent-sdk-stage.XXXXXX")"
  cp -p "$source" "$staged"
  chmod 0755 "$staged"
  mv -f "$staged" "$target"
  echo "[bun-build] claude sdk executable: $target"
}

stage_qodercli_runtime() {
  local source executable target_dir staged target version
  source="$BACKEND_TS_DIR/node_modules/@qoder-ai/qodercli/bundle"
  executable="$source/qodercli.js"
  [ -f "$executable" ] || {
    echo "[bun-build] missing exact-pinned Qoder CLI bundle: $executable" >&2
    exit 1
  }
  version="$(bun -e "console.log(require('$BACKEND_TS_DIR/node_modules/@qoder-ai/qodercli/package.json').version)")"
  [ "$version" = "1.1.40" ] || {
    echo "[bun-build] Qoder CLI version $version does not match required 1.1.40" >&2
    exit 1
  }
  target="$OUTFILE.qodercli"
  target_dir="$(dirname "$target")"
  staged="$(mktemp -d "$target_dir/.qodercli-stage.XXXXXX")"
  cp -R "$source/." "$staged/"
  mv "$staged/qodercli.js" "$staged/qodercli.mjs"
  chmod 0755 "$staged/qodercli.mjs"
  rm -rf "$target"
  mv -f "$staged" "$target"
  rm -f "$OUTFILE.qodercli.mjs"
  echo "[bun-build] qodercli runtime: $target"
}

stage_pi_policy_extension() {
  local source target_dir staged target
  source="$BACKEND_TS_DIR/src/providers/pi/xuanwuPolicyExtension.ts"
  [ -f "$source" ] || {
    echo "[bun-build] missing Pi policy extension: $source" >&2
    exit 1
  }
  target="$OUTFILE.pi-policy-extension.ts"
  target_dir="$(dirname "$target")"
  staged="$(mktemp "$target_dir/.pi-policy-extension-stage.XXXXXX")"
  cp -p "$source" "$staged"
  chmod 0644 "$staged"
  mv -f "$staged" "$target"
  echo "[bun-build] pi policy extension: $target"
}

resolve_build_stamp() {
  local revision dirty
  revision="nogit"
  dirty="clean"
  if command -v git >/dev/null 2>&1 && git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    revision="$(git -C "$ROOT_DIR" rev-parse --short=12 HEAD 2>/dev/null || printf 'nogit')"
    if [ -n "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=normal -- . ':!dist')" ]; then
      dirty="dirty"
    fi
  fi
  printf '%s-%s-%s' "$(date -u '+%Y%m%dT%H%M%SZ')" "$revision" "$dirty"
}

require_cmd bun
OUTFILE="$(normalize_output_path "$OUTFILE")"
APP_VERSION="$(resolve_version)"
BUILD_STAMP="$(resolve_build_stamp)"

echo "[bun-build] version: $APP_VERSION"
echo "[bun-build] build_stamp: $BUILD_STAMP"
echo "[bun-build] outfile: $OUTFILE"

(
  cd "$BACKEND_TS_DIR"
  XUANWU_BUILD_VERSION="$APP_VERSION" \
  XUANWU_BUILD_STAMP="$BUILD_STAMP" \
    bun build ./src/main.ts --compile '--env=XUANWU_BUILD_*' --outfile "$OUTFILE"
)

bash "$ROOT_DIR/scripts/stage-source-plugins.sh" "$OUTFILE.source-plugins"
stage_claude_sdk_executable
stage_qodercli_runtime
stage_pi_policy_extension
"$BACKEND_TS_DIR/scripts/build-macos-notifier.sh" "$OUTFILE.notifier" "$(resolve_codesign_identity)"
sign_binary_if_possible
printf '%s\n' "$BUILD_STAMP" > "$OUTFILE.build.stamp"
echo "[bun-build] binary: $OUTFILE"
echo "[bun-build] stamp: $OUTFILE.build.stamp"
echo "[bun-build] summary: version=$APP_VERSION build_stamp=$BUILD_STAMP artifact=$(basename "$OUTFILE")"
