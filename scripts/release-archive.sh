# 由 package-release.sh 引入。归档自己带构建身份，断点续打时可能还没有 release.json。
archive_identity() {
  printf '%s\n' "$1" "$2" "$3"
}

# 新玄武靠这些钩子知道主人自己的 Codex、Claude、agy 会话。考题不进包。
stage_agent_hooks() {
  local from="$1/scripts/agent-hooks" to="$2/scripts/agent-hooks" name
  mkdir -p "$to"
  for name in install.mjs release.mjs settings.mjs record-hook.mjs session-hook.mjs; do cp "$from/$name" "$to/$name"; done
}

sign_macos_binary() {
  /usr/bin/codesign --force --sign - --timestamp=none "$1"
}

# 只取归档里的程序做检查，不执行其他架构的程序，也不信文件名和工作目录里的副本。
archive_matches() {
  local archive="$1" version="$2" revision="$3" target="$4" binary="$WORK_DIR/check-xuanwu" format
  tar -xOzf "$archive" ./xuanwu.release | cmp -s - <(archive_identity "$version" "$revision" "$target") || return 1
  tar -xOzf "$archive" ./xuanwu > "$binary" || return 1
  format="$(LC_ALL=C file -b "$binary")" || return 1
  case "$target:$format" in
    bun-linux-arm64:ELF*64-bit*aarch64*|bun-linux-x64:ELF*64-bit*x86-64*) return 0 ;;
    bun-darwin-arm64:Mach-O*arm64*|bun-darwin-x64:Mach-O*x86_64*)
      /usr/bin/codesign --verify --strict --verbose=2 "$binary" || return 1
      /usr/bin/codesign -dv "$binary" 2>&1 | grep -Fx 'Signature=adhoc' >/dev/null ;;
    *) return 1 ;;
  esac
}
