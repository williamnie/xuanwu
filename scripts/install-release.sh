#!/usr/bin/env bash
set -euo pipefail

if [ "${XUANWU_MANAGED_EXECUTION:-}" = "1" ] ||
  { [ -n "${PI_PACKAGE_DIR:-}" ] && [ -n "${XUANWU_CODEX_SERVER_MODE:-}" ]; }; then
  echo "[deploy-guard] denied: live deployment cannot run from a Runner-managed provider process." >&2
  exit 78
fi

REPO="${XUANWU_REPO:-williamnie/xuanwu}"
VERSION="${XUANWU_VERSION:-latest}"
VERIFY_ATTESTATION="${XUANWU_VERIFY_ATTESTATION:-auto}"
ADDR="${XUANWU_ADDR:-0.0.0.0:3008}"
CORE_ADDR="${XUANWU_CORE_ADDR:-127.0.0.1:3009}"
AGENTIC_ADDR="${XUANWU_AGENTIC_ADDR:-127.0.0.1:3010}"
LABEL="${XUANWU_LAUNCHD_LABEL:-com.xiaobei.xuanwu}"
WEB_LABEL="${LABEL}.web"
CORE_LABEL="${LABEL}.core"
AGENTIC_LABEL="${LABEL}.agentic"
UPDATER_LABEL="${LABEL}.updater"
SERVICE_NAME="${XUANWU_SERVICE_NAME:-xuanwu}"
INSTALL_DIR="${XUANWU_INSTALL_DIR:-$HOME/.local/bin}"
STATE_DIR="${XUANWU_STATE_DIR:-$HOME/.local/state/xuanwu}"
LOG_DIR="${XUANWU_LOG_DIR:-$STATE_DIR/logs}"
BACKUP_DIR="${XUANWU_BACKUP_DIR:-$STATE_DIR-backups}"
DB_PATH="${XUANWU_DB:-${XUANWU_DEPLOY_DB:-$STATE_DIR/runner.db}}"
AUTH_TOKEN_FILE="${XUANWU_AUTH_TOKEN_FILE:-$STATE_DIR/auth_token}"
AUTH_TOKEN="${XUANWU_AUTH_TOKEN:-}"
AUTH_TOKEN_CREATED=0
LINGER_MISSING=0
BIN_PATH="$INSTALL_DIR/xuanwu"
CLAUDE_SDK_EXECUTABLE_PATH="$BIN_PATH.claude-agent-sdk"
QODERCLI_RUNTIME_PATH="$BIN_PATH.qodercli"
QODERCLI_EXECUTABLE_PATH="$QODERCLI_RUNTIME_PATH/qodercli.mjs"
PI_POLICY_EXTENSION_PATH="$BIN_PATH.pi-policy-extension.ts"
DAEMON_PATH="$INSTALL_DIR/xuanwu-daemon"
INSTALLER_PATH="$INSTALL_DIR/xuanwu-install"
UPDATER_PATH="$INSTALL_DIR/xuanwu-update"
PATH_VALUE="${XUANWU_PATH:-$PATH}"
CODEX_CMD="${XUANWU_CODEX_CMD:-}"
CODEX_SERVER_MODE="${XUANWU_CODEX_SERVER_MODE:-cli}"
CODEX_APP_CMD="${XUANWU_CODEX_APP_CMD:-}"
CLAUDE_MODE="${XUANWU_CLAUDE_MODE:-}"
CLAUDE_AUTH_MODE="${XUANWU_CLAUDE_AUTH_MODE:-}"
CLAUDE_API_BASE_URL="${XUANWU_CLAUDE_API_BASE_URL:-${ANTHROPIC_BASE_URL:-}}"
CLAUDE_API_PATH="${XUANWU_CLAUDE_API_PATH:-}"
CLAUDE_API_KEY="${XUANWU_CLAUDE_API_KEY:-${ANTHROPIC_API_KEY:-}}"
CLAUDE_API_KEY_FILE="${XUANWU_CLAUDE_API_KEY_FILE:-$STATE_DIR/claude_api_key}"
CLAUDE_PLATFORM_CONFIG_DIR="${XUANWU_CLAUDE_PLATFORM_CONFIG_DIR:-${ANTHROPIC_CONFIG_DIR:-}}"
CLAUDE_PLATFORM_PROFILE="${XUANWU_CLAUDE_PLATFORM_PROFILE:-${ANTHROPIC_PROFILE:-}}"
QODER_AUTH_MODE="${XUANWU_QODER_AUTH_MODE:-local-cli}"
QODER_CONFIG_DIR="${XUANWU_QODER_CONFIG_DIR:-}"
QODER_CREDENTIAL_REF="${XUANWU_QODER_CREDENTIAL_REF:-}"
QODER_MODEL="${XUANWU_QODER_MODEL:-}"
PI_CHAT_TOOL_SURFACE="${XUANWU_PI_CHAT_TOOL_SURFACE:-bootstrap_v2}"
AGENT_SKILL_TARGET="${XUANWU_AGENT_SKILL_TARGET:-codex}"
INSTALL_TOOLS="${XUANWU_INSTALL_TOOLS:-none}"
TOOLS_FAILED=""
if [ -z "$CLAUDE_MODE" ]; then
  CLAUDE_MODE="sdk"
fi
if [ -z "$CLAUDE_AUTH_MODE" ]; then
  if [ -n "$CLAUDE_PLATFORM_CONFIG_DIR" ] || [ -n "$CLAUDE_PLATFORM_PROFILE" ]; then
    CLAUDE_AUTH_MODE="platform-profile"
  elif [ -z "$CLAUDE_API_KEY" ] && [ ! -s "$CLAUDE_API_KEY_FILE" ]; then
    CLAUDE_AUTH_MODE="local-cli"
  else
    CLAUDE_AUTH_MODE="environment"
  fi
fi
AUDIT_LOG="$LOG_DIR/release-upgrade.log"
RESOLVED_VERSION=""

usage() {
  cat <<'HELP'
Install and run Xuanwu.

Usage:
  curl -fsSL https://raw.githubusercontent.com/williamnie/xuanwu/main/scripts/install-release.sh | bash

新玄武默认装中枢，再运行一次就升级。也可以在下载脚本后运行：
  bash install-release.sh node       只装干活端，首次需要 XUANWU_PAIR
  bash install-release.sh uninstall  卸载新玄武，保留数据和备份
  bash install-release.sh restore-old  卸载新玄武并恢复切换时停掉的老服务
老玄武不会自动搬数据。确认要停用老服务时可加 --yes。

旧版发布包的设置：
  XUANWU_VERSION=v0.1.0          Install a fixed release tag instead of latest
  XUANWU_ADDR=0.0.0.0:3008       Service listen address
  XUANWU_CORE_ADDR=127.0.0.1:3009 Internal Core listen address
  XUANWU_AGENTIC_ADDR=127.0.0.1:3010 Internal Agentic Worker listen address
  XUANWU_INSTALL_DIR=~/.local/bin Binary install directory
  XUANWU_STATE_DIR=~/.local/state/xuanwu
  XUANWU_CODEX_CMD=/path/to/codex Codex CLI path
  XUANWU_CODEX_SERVER_MODE=cli|app Codex server backend
  XUANWU_CODEX_APP_CMD=/path/to/app/codex Codex App bundled server command
  XUANWU_CLAUDE_MODE=sdk|cli-fallback Claude provider mode
  XUANWU_CLAUDE_AUTH_MODE=environment|local-cli|platform-profile
  XUANWU_CLAUDE_API_BASE_URL=https://... Claude/Anthropic API base URL
  XUANWU_CLAUDE_API_PATH=/... Optional path appended to the API base URL
  XUANWU_CLAUDE_API_KEY=...     Claude API key (persisted to a mode-0600 state file)
  XUANWU_CLAUDE_PLATFORM_CONFIG_DIR=... Anthropic profile config directory
  XUANWU_CLAUDE_PLATFORM_PROFILE=... Anthropic profile name
  XUANWU_QODER_AUTH_MODE=local-cli|pat-env|pat-secret-ref|service-account-secret-ref
  XUANWU_QODER_CONFIG_DIR=...     Qoder CLI config directory
  XUANWU_QODER_CREDENTIAL_REF=secret://...|env://... Qoder credential locator
  XUANWU_PI_CHAT_TOOL_SURFACE=bootstrap_v2|legacy_full PI chat tool-surface rollback selector
  XUANWU_AGENT_SKILL_TARGET=codex|claude|all|none Install the bundled agent Skill (default: codex)
  XUANWU_INSTALL_TOOLS=dws,lark-cli,herdr|all|none Also install these tools into ~/.local (default: none)
                                dws: DingTalk messages; lark-cli: Feishu messages (needs Node.js);
                                herdr: run Claude Code in a terminal you can take over
  XUANWU_CODEX_SKILLS_DIR=...   Override the Codex Skills directory
  XUANWU_CLAUDE_SKILLS_DIR=...  Override the Claude Code Skills directory
  XUANWU_AUTH_TOKEN=...          Custom bearer token for remote access
  XUANWU_AUTH_TOKEN_FILE=...     Generated token file path
  XUANWU_VERIFY_ATTESTATION=auto|require|skip

After installation, use `xuanwu-daemon status|doctor|restart|uninstall`
and `xuanwu-update check|upgrade|rollback`.
`uninstall` keeps the state directory and database.
HELP
}

log() { printf '[install] %s\n' "$*"; }
fail() { printf '[install] ERROR: %s\n' "$*" >&2; exit 1; }
warn() { printf '[install] WARNING: %s\n' "$*" >&2; }

case "$CLAUDE_AUTH_MODE" in
  environment) ;;
  local-cli) ;;
  platform-profile) [ "$CLAUDE_MODE" = "sdk" ] || fail "XUANWU_CLAUDE_AUTH_MODE=platform-profile requires sdk mode" ;;
  *) fail "XUANWU_CLAUDE_AUTH_MODE must be environment, local-cli, or platform-profile" ;;
esac
case "$QODER_AUTH_MODE" in
  local-cli|pat-env) ;;
  pat-secret-ref|service-account-secret-ref)
    [ -n "$QODER_CREDENTIAL_REF" ] || fail "XUANWU_QODER_CREDENTIAL_REF is required for $QODER_AUTH_MODE"
    ;;
  *) fail "XUANWU_QODER_AUTH_MODE must be local-cli, pat-env, pat-secret-ref, or service-account-secret-ref" ;;
esac
case "$PI_CHAT_TOOL_SURFACE" in
  bootstrap_v2|legacy_full) ;;
  *) fail "XUANWU_PI_CHAT_TOOL_SURFACE must be bootstrap_v2 or legacy_full" ;;
esac
case "$AGENT_SKILL_TARGET" in
  codex|claude|all|none) ;;
  *) fail "XUANWU_AGENT_SKILL_TARGET must be codex, claude, all, or none" ;;
esac
case "$INSTALL_TOOLS" in
  all) INSTALL_TOOLS="dws,lark-cli,herdr" ;;
  none) INSTALL_TOOLS="" ;;
esac
for tool in ${INSTALL_TOOLS//,/ }; do
  case "$tool" in
    dws|lark-cli|herdr) ;;
    *) fail "XUANWU_INSTALL_TOOLS must be all, none, or a comma-separated list of dws, lark-cli, herdr" ;;
  esac
done
if [ -n "$CLAUDE_PLATFORM_PROFILE" ] && [[ ! "$CLAUDE_PLATFORM_PROFILE" =~ ^[A-Za-z0-9_.-]+$ || "$CLAUDE_PLATFORM_PROFILE" = "." || "$CLAUDE_PLATFORM_PROFILE" = ".." ]]; then
  fail "XUANWU_CLAUDE_PLATFORM_PROFILE is invalid"
fi

audit() {
  local outcome="$1"
  mkdir -p "$LOG_DIR"
  chmod 700 "$LOG_DIR" 2>/dev/null || true
  printf '%s action=install outcome=%s version=%s actor=%q actor_kind=%q audit_ref=%q reason=%q\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$outcome" "${RESOLVED_VERSION:-$VERSION}" \
    "${XUANWU_AUDIT_ACTOR:-${USER:-unknown}}" "${XUANWU_AUDIT_ACTOR_KIND:-user}" \
    "${XUANWU_AUDIT_REF:-shell:install-release}" "${XUANWU_AUDIT_REASON:-manual install}" >> "$AUDIT_LOG"
  chmod 600 "$AUDIT_LOG" 2>/dev/null || true
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    fail "missing required command: $1"
  fi
}

xml_escape() {
  # 不用 ${x//a/b}：bash 5.2 起，替换成的文字里的 & 另有意思。
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

service_url() {
  local addr="$1"
  if [[ "$addr" == 0.0.0.0:* ]]; then
    printf 'http://127.0.0.1:%s' "${addr##*:}"
    return
  fi
  if [[ "$addr" == :* ]]; then
    printf 'http://127.0.0.1%s' "$addr"
  else
    printf 'http://%s' "$addr"
  fi
}

detect_platform() {
  local os arch
  case "$(uname -s)" in
    Darwin) os="darwin" ;;
    Linux) os="linux" ;;
    *) fail "unsupported OS: $(uname -s)" ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch="arm64" ;;
    x86_64|amd64) arch="amd64" ;;
    *) fail "unsupported architecture: $(uname -m)" ;;
  esac
  printf '%s %s\n' "$os" "$arch"
}

release_asset_url() {
  local asset="$1"
  if [ "$VERSION" = "latest" ]; then
    printf 'https://github.com/%s/releases/latest/download/%s' "$REPO" "$asset"
    return
  fi
  printf 'https://github.com/%s/releases/download/%s/%s' "$REPO" "$VERSION" "$asset"
}

checksum_for() {
  local checksums="$1" name="$2"
  awk -v name="$name" '{ file=$2; sub(/^\*/, "", file); if (file == name) { print $1; exit } }' "$checksums"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

verify_download() {
  local path="$1" name="$2" checksums="$3" expected actual
  expected="$(checksum_for "$checksums" "$name")"
  [ -n "$expected" ] || fail "checksums.txt has no entry for $name"
  actual="$(sha256_file "$path")"
  [ "$actual" = "$expected" ] || fail "SHA-256 mismatch for $name"
}

verify_attestation() {
  local archive="$1"
  case "$VERIFY_ATTESTATION" in
    skip) return 0 ;;
    auto|require) ;;
    *) fail "XUANWU_VERIFY_ATTESTATION must be auto, require, or skip" ;;
  esac
  if ! command -v gh >/dev/null 2>&1; then
    [ "$VERIFY_ATTESTATION" = "require" ] && fail "gh is required for release attestation verification"
    log "warning: gh not found; SHA-256 verified but signed provenance was not checked"
    return 0
  fi
  if ! gh attestation verify "$archive" --repo "$REPO" \
    --signer-workflow "$REPO/.github/workflows/release.yml" >/dev/null; then
    [ "$VERIFY_ATTESTATION" = "require" ] && fail "GitHub artifact attestation verification failed"
    log "warning: SHA-256 verified but signed GitHub provenance is unavailable"
    return 0
  fi
  log "verified signed GitHub provenance"
}

release_version() {
  sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1
}

release_qoder_cli_version() {
  local version
  # 旧发布包未声明该字段，保留当时冻结的 CLI 配对；新包必须精确校验自己的版本。
  if ! grep -q '"qoder_cli_version"[[:space:]]*:' "$1"; then
    printf '1.1.23'
    return
  fi
  version="$(sed -n 's/^[[:space:]]*"qoder_cli_version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1" | head -n 1)"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "release metadata contains invalid qoder_cli_version"
  printf '%s' "$version"
}

resolve_codex_cmd() {
  if [ -n "$CODEX_CMD" ]; then
    printf '%s' "$CODEX_CMD"
    return
  fi
  if ! command -v codex >/dev/null 2>&1; then
    # Codex 不是必需的：玄武助手可以用 API Key 或订阅账号登录；装好 Codex 后重启服务即可使用。
    warn "codex not found; Codex sessions are unavailable until it is installed (set XUANWU_CODEX_CMD to override)"
    printf 'codex'
    return
  fi
  command -v codex
}

install_bundled_agent_skill() {
  local package_dir="$1" installer
  installer="$package_dir/scripts/install-agent-skill.sh"
  [ "$AGENT_SKILL_TARGET" != "none" ] || {
    log "skipped bundled agent Skill installation"
    return 0
  }
  if [ ! -f "$package_dir/skills/xuanwu/SKILL.md" ] || [ ! -f "$installer" ]; then
    log "warning: release $RESOLVED_VERSION does not include the bundled Xuanwu agent Skill; continuing for compatibility"
    return 0
  fi
  bash "$installer" "$AGENT_SKILL_TARGET"
}

# 新包和旧包共用下载、校验入口。脚本也要能直接用 curl | bash，不能依赖源码目录。
core_mac_enabled() {
  local disabled
  disabled="$(launchctl print-disabled "$domain")" || return 1
  if grep -F "\"$1\"" <<<"$disabled" | grep -Eq '=> (disabled|true)'; then
    echo no
  else
    echo yes
  fi
}

core_stop() {
  local name="$1" before after
  if [ "$os" = darwin ]; then
    before="$(core_mac_enabled "$name")" || return 1
    launchctl disable "$domain/$name" || return 1
    launchctl bootout "$domain/$name" >/dev/null 2>&1 || true
    for _ in {1..120}; do
      launchctl print "$domain/$name" >/dev/null 2>&1 || return 0
      sleep 0.25
    done
    # disable 和 bootout 分开生效。服务还在时只还原自启，不能再启动一份。
    warn "$name 没停下来"
    if [ "$before" = yes ] && ! launchctl enable "$domain/$name"; then
      autostart_failed=yes
    fi
    if ! after="$(core_mac_enabled "$name")" || [ "$after" != "$before" ]; then
      autostart_failed=yes
    fi
    if [ "$autostart_failed" = yes ]; then warn "$name 自启状态恢复失败，请检查 $domain/$name"; fi
    return 1
  fi
  systemctl --user disable --now "$name.service"
}

core_start() {
  local name="$1"
  if [ "$os" = darwin ]; then
    launchctl enable "$domain/$name" || return 1
    for _ in {1..20}; do
      launchctl bootstrap "$domain" "$units/$name.plist" 2>/dev/null && return 0
      sleep 0.5
    done
    launchctl bootstrap "$domain" "$units/$name.plist"
  else
    systemctl --user daemon-reload && systemctl --user enable --now "$name.service"
  fi
}

core_ready() {
  for _ in {1..120}; do
    if [ "$role" = hub ]; then
      curl -fsS -m 2 http://127.0.0.1:3570/api/alive 2>/dev/null | grep -Eq '"ok":[[:space:]]*true' && return 0
    elif grep -q '"node.connected"' "$logfile" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
  done
  warn "玄武没能启动或连上中枢，日志在 $logfile"
  return 1
}

core_restart() {
  # 两种系统都让节点写到独立的日志，避免上次的连接被当成本次成功。
  if [ -f "$logfile" ]; then mv -f "$logfile" "$logfile.old" || return 1; fi
  core_start "$name" && core_ready
}

service_env() { # 服务里要留着的设置：这次带了就用这次的（带空的就是去掉），没带就照原来的服务文件，$2 是老玄武的
  local key value file
  for key in XUANWU_FCM_SERVICE_ACCOUNT_FILE XUANWU_LAN_IP XUANWU_RELEASE_VERIFIERS; do
    value="${!key-}"
    if [ -z "${!key+x}" ]; then
      if [ "$os" != darwin ]; then grep -E "^Environment=[\"']?$key=" "$1" 2>/dev/null | tail -n 1 || true; continue; fi
      for file in "$1" "${2:-}"; do
        if [ -f "$file" ] && value="$(plutil -extract "EnvironmentVariables.$key" raw -expect string -o - "$file" 2>/dev/null)"; then break; fi
        value=""
      done
    fi
    [ -n "$value" ] || continue
    value="$(printf '%s' "$value" | tr '\n' ' ')"
    if [ "$os" = darwin ]; then printf '<key>%s</key><string>%s</string>\n' "$key" "$(xml_escape "$value")"
    else printf 'Environment="%s=%s"\n' "$key" "$(printf '%s' "$value" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g')"; fi
  done
}

core_registration() {
  if [ "$os" = darwin ]; then
    local plist=""
    # 老玄武配过锁屏提醒的话，接着用那一份。
    if [ "$role" = hub ]; then plist="$units/$CORE_LABEL.plist"; fi
    cat <<XML
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$name</string>
<key>ProgramArguments</key><array><string>$(xml_escape "$app/xuanwu")</string><string>$role</string></array>
<key>WorkingDirectory</key><string>$(xml_escape "$app")</string>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>$(xml_escape "$PATH_VALUE")</string>
<key>LANG</key><string>en_US.UTF-8</string>
XML
    service_env "$unit" "$plist"
    cat <<XML
</dict>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>ExitTimeOut</key><integer>20</integer>
<key>StandardOutPath</key><string>$(xml_escape "$logfile")</string>
<key>StandardErrorPath</key><string>$(xml_escape "$logfile")</string>
</dict></plist>
XML
  else
    cat <<UNIT
[Unit]
Description=Xuanwu $role (release)
After=network-online.target
[Service]
WorkingDirectory=$app
ExecStart="$app/xuanwu" $role
Environment="PATH=$PATH_VALUE"
$(service_env "$unit")
StandardOutput=append:$logfile
StandardError=inherit
Restart=on-failure
RestartSec=10
TimeoutStopSec=20
[Install]
WantedBy=default.target
UNIT
  fi
}

core_find_old() {
  local old answer="" candidates active enabled
  if [ "$os" = darwin ]; then
    candidates=("$UPDATER_LABEL" "$WEB_LABEL" "$AGENTIC_LABEL" "$CORE_LABEL" "$LABEL")
  else
    candidates=("$SERVICE_NAME-updater" "$SERVICE_NAME-web" "$SERVICE_NAME-agentic" "$SERVICE_NAME-core" "$SERVICE_NAME" "$SERVICE_NAME-node")
  fi
  for old in "${candidates[@]}"; do
    [ -f "$units/$old.$suffix" ] || continue
    # Linux 上源码版的新中枢也叫 xuanwu-core，不能当老玄武停掉。
    if [ "$os" = linux ] && [ "$old" = "$SERVICE_NAME-core" ] &&
      grep -q 'src/core/web/main.ts' "$units/$old.$suffix"; then continue; fi
    # 旧安装器有时同时留下单服务和拆分服务的文件。只恢复切换前的启用、运行状态。
    active=no enabled=no
    if [ "$os" = darwin ]; then
      launchctl print "$domain/$old" >/dev/null 2>&1 && active=yes
      enabled="$(core_mac_enabled "$old")"
    else
      systemctl --user is-active --quiet "$old.service" && active=yes
      systemctl --user is-enabled --quiet "$old.service" && enabled=yes
    fi
    if [ "$active" = yes ] || [ "$enabled" = yes ]; then
      printf '%s %s %s\n' "$active" "$enabled" "$old" >> "$work/old"
    fi
  done
  # 切换记录只供退回用。卸载后老服务可能被手动开回来，必须先看当前状态。
  if [ ! -s "$work/old" ]; then
    if [ -d "$app" ] || [ -f "$base/old-services" ]; then return 0; fi
    if [ ! -f "$DB_PATH" ] && [ ! -x "$BIN_PATH" ]; then return 0; fi
  fi
  log "发现老玄武。继续会停掉老服务和自启，旧程序和数据原地保留，不会自动导入。"
  log "新玄武使用 $data。中枢网页改到 3570，设备需要重新配对。"
  log "要退回，先在新玄武里断开钉钉，再运行 bash \"$app/install-release.sh\" restore-old"
  touch "$work/old" "$work/stopped"
  [ "$confirmed" = yes ] && return 0
  printf '确认切换吗？[y/N] ' >&2
  # curl | bash 的标准输入是脚本本身，不能拿来读确认。
  if [ -n "${BASH_SOURCE[0]:-}" ]; then
    read -r answer || true
  elif [ -t 2 ]; then
    read -r answer </dev/tty || true
  fi
  case "$answer" in y|Y|yes|YES) ;; *) fail "没有确认，老玄武保持原样" ;; esac
}

core_restore_old() {
  local active enabled old
  [ -s "$1" ] || return 0
  # 先恢复底层的 core，再开依赖它的网页。
  while read -r active enabled old; do
    if [ "$os" = darwin ]; then
      if [ "$active" = yes ]; then
        launchctl print "$domain/$old" >/dev/null 2>&1 || core_start "$old" || return 1
        if [ "$enabled" = no ]; then launchctl disable "$domain/$old" || return 1; fi
      else
        launchctl enable "$domain/$old" || return 1
      fi
    else
      if [ "$enabled" = yes ]; then systemctl --user enable "$old.service" || return 1; fi
      if [ "$active" = yes ]; then systemctl --user start "$old.service" || return 1; fi
    fi
  done < <(awk '{ lines[NR]=$0 } END { for(i=NR;i;i--) print lines[i] }' "$1")
}

core_uninstall() {
  if [ "$action" = restore-old ] && [ ! -f "$base/old-services" ]; then
    fail "没有找到上次切换的记录"
  fi
  if [ -f "$app/role" ]; then
    if [ -f "$unit" ]; then
      core_stop "$name"
      rm -f "$unit"
      if [ "$os" = linux ]; then systemctl --user daemon-reload; fi
    fi
    core_remove_session_hooks
    rm -rf "$app"
    log "已卸载。数据保留在 $data，备份也保留了。"
  fi
  if [ "$action" = restore-old ]; then
    core_restore_old "$base/old-services"
    rm -f "$base/old-services"
    log "已退回。原来手动启动的老玄武，请用原命令再打开。"
  fi
}

# 只在停服后进入回退流程。恢复失败时保留现场和备份，不能报成已经退回。
core_rollback() {
  # 目录改名是原子的。即使刚改完名就收到了退出信号，也能找到这次备份。
  if [ ! -d "$work/backup" ]; then backup="$base/previous"; fi
  if [ "$swapped" = yes ]; then
    if [ -f "$unit" ]; then
      core_stop "$name" || return 1
      rm -f "$unit" || return 1
    fi
    if [ -d "$app" ]; then mv "$app" "$work/failed-app" || return 1; fi
    if [ -d "$data" ]; then mv "$data" "$work/failed-data" || return 1; fi
    if [ -d "$backup/data" ]; then mv "$backup/data" "$data" || return 1; fi
    if [ -f "$backup/service" ]; then cp -p "$backup/service" "$unit" || return 1; fi
    if [ "$os" = linux ]; then systemctl --user daemon-reload || return 1; fi
  fi
  # 备份改名失败时，数据和服务文件尚未动过，只需把程序移回去。
  if [ -d "$backup/app" ]; then mv "$backup/app" "$app" || return 1; fi
  if [ "$backup" = "$base/previous" ]; then mv "$backup" "$work/backup" || return 1; fi
  if [ -d "$work/saved/previous" ]; then mv "$work/saved/previous" "$base/" || return 1; fi
  if [ "$stopped" = yes ]; then
    core_restart || return 1
    if [ "$os" = darwin ]; then
      launchctl print "$domain/$name" >/dev/null 2>&1 || return 1
      [ "$(core_mac_enabled "$name")" = yes ] || return 1
    else
      systemctl --user is-active --quiet "$name.service" || return 1
      systemctl --user is-enabled --quiet "$name.service" || return 1
    fi
  fi
  core_restore_old "$work/stopped" || return 1
  [ "$autostart_failed" = no ] || return 1
  warn "安装失败，已退回安装前的状态。"
}

core_finish() {
  if [ "$pending" = yes ]; then
    if ! core_rollback; then
      warn "自动恢复没有完成，请检查 $work 和 $logfile"
      work=""
    fi
  fi
  if [ -n "$work" ]; then rm -rf "$work"; fi
  rmdir "$base/lock"
}

# 只登记本机的会话记录，不带提交核对。新版已经起来了才装，装不上只提醒。
# 脚本和账本放在程序目录外面，卸载、退回时只收回自己加的。
core_session_hooks() {
  local from="$app/scripts/agent-hooks" to="$base/session-hooks" said
  if [ ! -f "$from/release.mjs" ]; then return 0; fi
  if ! command -v node >/dev/null 2>&1; then
    warn "没有 node，看不到你自己开的 Codex、Claude、agy 会话。装好 Node 后再运行一次安装命令"
  elif said="$(mkdir -p "$to" && cp "$from/release.mjs" "$from/settings.mjs" "$from/record-hook.mjs" "$to/" &&
    node "$to/release.mjs" install "$to" 2>&1 </dev/null)"; then
    log "$said"
  else
    warn "没能登记你自己开的 Codex、Claude、agy 会话，玄武暂时看不到它们：$said"
  fi
}

core_remove_session_hooks() {
  local to="$base/session-hooks" said
  if [ ! -f "$to/ledger.json" ]; then return 0; fi
  if said="$(node "$to/release.mjs" remove "$to" 2>&1 </dev/null)"; then
    if [ ! -f "$to/ledger.json" ]; then rm -rf "$to"; fi
    log "$said"
  else
    warn "会话钩子没能还原：$said。处理好后运行 node \"$to/release.mjs\" remove \"$to\""
  fi
}

core_release() (
  umask 077
  role="$requested_role"
  base="$HOME/.xuanwu/core-release"
  app="$base/app"
  mkdir -p "$base"
  mkdir "$base/lock" 2>/dev/null || fail "已有安装在进行，请检查 $base/lock"
  work="" pending=no swapped=no stopped=no autostart_failed=no
  trap core_finish EXIT
  trap 'exit 1' INT TERM HUP
  if [ -f "$app/role" ]; then
    installed="$(cat "$app/role")"
    [ -z "$role" ] || [ "$role" = "$installed" ] || fail "这台已装 $installed，要换用途请先卸载"
    role="$installed"
  fi
  role="${role:-hub}"
  case "$role" in
    hub) data="$HOME/.xuanwu/core-home"; name=xuanwu-core ;;
    node) data="$HOME/.xuanwu/core-node"; name=xuanwu-core-node ;;
    *) fail "无法识别已安装的用途" ;;
  esac
  if [ "$os" = darwin ]; then
    domain="gui/$(id -u)"
    units="$HOME/Library/LaunchAgents"
    suffix=plist
  else
    units="$HOME/.config/systemd/user"
    suffix=service
    # 旧发布包已有 xuanwu-core.service，不能覆盖它。
    if [ "$role" = hub ]; then name=xuanwu-core-hub; fi
  fi
  unit="$units/$name.$suffix"
  logfile="$HOME/.xuanwu/logs/$name.log"
  if [ -f "$unit" ] && ! grep -Fq 'core-release/app/xuanwu' "$unit"; then
    fail "$unit 属于其他安装，请先停用并移走它"
  fi
  if [ "$action" != install ]; then core_uninstall; exit 0; fi
  [ ! -L "$data" ] || fail "数据目录是链接，无法安全备份，请先检查 $data"
  work="$(mktemp -d "$base/install.XXXXXX")"
  mv "$tmp/package" "$work/new"
  printf '%s\n' "$role" > "$work/new/role"
  if [ "$role" = node ]; then
    if [ -n "${XUANWU_PAIR:-}" ]; then
      pair='^xuanwu://pair\?hub=(https?://[a-zA-Z0-9.:-]+)&token=([a-zA-Z0-9_-]+)$'
      [[ "$XUANWU_PAIR" =~ $pair ]] || fail "请从玄武网页的「设备」里重新拿配对信息"
      printf '{"hub":"%s","token":"%s"}\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" > "$work/node.json"
    elif [ ! -s "$data/node.json" ]; then
      fail "第一次装干活端，请带上网页「设备」里给的 XUANWU_PAIR"
    fi
  fi
  core_registration > "$work/new-service"
  if [ "$os" = darwin ]; then plutil -lint "$work/new-service" >/dev/null; fi
  core_find_old
  mkdir -p "$units" "$HOME/.xuanwu/logs"
  backup="$work/backup"
  mkdir "$backup"
  if [ -f "$unit" ]; then cp -p "$unit" "$backup/service"; fi

  pending=yes
  if [ -f "$unit" ]; then
    core_stop "$name"
    stopped=yes
  fi
  if [ "$role" = hub ] && curl -s -m 2 http://127.0.0.1:3570/ >/dev/null; then
    fail "3570 已经有别的程序在用，请先关掉它"
  fi
  if [ -f "$work/stopped" ]; then
    while read -r active enabled old; do
      printf '%s %s %s\n' "$active" "$enabled" "$old" >> "$work/stopped"
      core_stop "$old"
    done < "$work/old"
    if curl -s -m 2 "$(service_url "$ADDR")/health" >/dev/null; then fail "老玄武还在运行"; fi
  fi
  # 停机后复制整个数据目录，连同配对、密钥和 SQLite 日志一起保留。程序在同一文件系统内改名。
  if [ -d "$data" ]; then cp -Rp "$data" "$backup/data"; fi
  if [ -d "$app" ]; then mv "$app" "$backup/app"; fi
  # 新备份就位才允许启动新版。先保管好上一份，整次升级成功后再随临时目录清理。
  if [ -d "$backup/app" ] || [ -d "$backup/data" ]; then
    if [ -d "$base/previous" ]; then
      mkdir "$work/saved"
      mv "$base/previous" "$work/saved/"
    fi
    mv "$backup" "$base/previous" || fail "升级备份没能放到 $base/previous，取消安装"
    backup="$base/previous"
  fi
  swapped=yes
  mv "$work/new" "$app"
  if [ -f "$work/node.json" ]; then
    mkdir -p "$data"
    mv -f "$work/node.json" "$data/node.json"
  fi
  mv -f "$work/new-service" "$unit"
  core_restart
  if [ -f "$work/stopped" ]; then mv "$work/stopped" "$base/old-services"; fi
  pending=no
  if [ "$backup" = "$base/previous" ]; then
    log "上一次的程序和数据备份在 $base/previous，请妥善保管。"
  fi
  if [ "$os" = linux ]; then
    USER="${USER:-$(id -un)}" ensure_user_linger
  fi
  core_session_hooks
  if [ "$role" = hub ]; then
    log "新玄武 $RESOLVED_VERSION 已启动，打开 http://127.0.0.1:3570，运行 \"$app/xuanwu\" code 取登录码。"
  else
    log "干活端 $RESOLVED_VERSION 已连上玄武。"
  fi
  log "再运行安装命令即可升级。卸载并保留数据：bash \"$app/install-release.sh\" uninstall"
  if [ -f "$base/old-services" ]; then log "退回老玄武前先断开钉钉，再运行 bash \"$app/install-release.sh\" restore-old"; fi
)

download_binary() {
  local os="$1" arch="$2" core asset url tmp archive checksums metadata staged sdk_staged qoder_staged qoder_previous pi_policy_staged daemon_staged installer_staged updater_staged binary_version qoder_version expected_qoder_version
  tmp="$(mktemp -d)"
  download_dir="$tmp"
  trap 'rm -rf "$download_dir"' EXIT
  archive="$tmp/xuanwu.tar.gz"
  checksums="$tmp/checksums.txt"
  metadata="$tmp/release.json"
  curl -fsSL --retry 3 -o "$checksums" "$(release_asset_url checksums.txt)"
  curl -fsSL --retry 3 -o "$metadata" "$(release_asset_url release.json)"
  verify_download "$metadata" release.json "$checksums"
  # 先看清单是新玄武还是老玄武，两种包的名字不一样。
  if grep -Eq '"storage_compatibility"[[:space:]]*:[[:space:]]*"core-home"' "$metadata"; then core=yes; asset="xuanwu-core_${os}_${arch}.tar.gz"
  else core=no; asset="xuanwu_${os}_${arch}.tar.gz"; fi
  url="$(release_asset_url "$asset")"
  log "downloading $url"
  curl -fL --retry 3 -o "$archive" "$url"
  verify_download "$archive" "$asset" "$checksums"
  RESOLVED_VERSION="$(release_version "$metadata")"
  [ -n "$RESOLVED_VERSION" ] || fail "release.json does not contain a version"
  if [ "$VERSION" != "latest" ] && [ "$RESOLVED_VERSION" != "$VERSION" ]; then
    fail "release metadata version $RESOLVED_VERSION does not match requested $VERSION"
  fi
  verify_attestation "$archive"
  mkdir "$tmp/package"
  LC_ALL=C tar -xzf "$archive" -C "$tmp/package"
  if [ "$core" = yes ]; then
    [ -x "$tmp/package/xuanwu" ] || fail "新包缺少玄武程序"
    binary_version="$("$tmp/package/xuanwu" --version | awk 'NR == 1 { print $2 }')"
    [ "$binary_version" = "$RESOLVED_VERSION" ] || fail "程序版本和发布清单不一致"
    core_release
    exit 0
  fi
  [ -z "$requested_role" ] && [ ! -e "$tmp/package/xuanwu.release" ] && [ ! -d "$HOME/.xuanwu/core-release/app" ] ||
    fail "发布清单不是新玄武，已停止安装"
  tmp="$tmp/package"
  audit requested
  trap 'audit failed' ERR
  command -v node >/dev/null 2>&1 || warn "node not found; the optional Qoder code agent is unavailable"
  [ -x "$tmp/xuanwu" ] || fail "release asset does not contain executable binary"
  [ -x "$tmp/xuanwu.claude-agent-sdk" ] \
    || fail "release asset does not contain Claude Agent SDK native executable"
  [ -x "$tmp/xuanwu.qodercli/qodercli.mjs" ] \
    || fail "release asset does not contain exact-pinned Qoder CLI executable"
  [ -f "$tmp/xuanwu.qodercli/policies/sandbox-default.toml" ] \
    || fail "release asset does not contain Qoder CLI runtime policies"
  [ -f "$tmp/xuanwu.pi-policy-extension.ts" ] \
    || fail "release asset does not contain Pi policy extension"
  # 来源插件从 v0.3 起随包发布；装更早的版本时不带它，照常安装。
  if [ ! -d "$tmp/xuanwu.source-plugins" ]; then
    log "warning: release $RESOLVED_VERSION does not include source plugins; continuing for compatibility"
  fi
  binary_version="$("$tmp/xuanwu" --version | awk 'NR == 1 { print $2 }')"
  [ "$binary_version" = "$RESOLVED_VERSION" ] \
    || fail "binary version $binary_version does not match release metadata $RESOLVED_VERSION"
  expected_qoder_version="$(release_qoder_cli_version "$metadata")"
  # qodercli.mjs 要用 node 跑；没装 node 时 Qoder 本来就用不了，跳过校验而不是让整个安装失败。
  if command -v node >/dev/null 2>&1; then
    qoder_version="$("$tmp/xuanwu.qodercli/qodercli.mjs" --version | awk 'NR == 1 { print $1 }')"
    [ "$qoder_version" = "$expected_qoder_version" ] \
      || fail "Qoder CLI version $qoder_version does not match required $expected_qoder_version"
  else
    log "warning: node not found; skipped Qoder CLI version check (the optional Qoder agent needs node)"
  fi
  install_bundled_agent_skill "$tmp"
  mkdir -p "$INSTALL_DIR" "$STATE_DIR" "$LOG_DIR" "$(dirname "$AUTH_TOKEN_FILE")"
  sdk_staged="$INSTALL_DIR/.xuanwu.claude-agent-sdk.stage.$$"
  install -m 0755 "$tmp/xuanwu.claude-agent-sdk" "$sdk_staged"
  mv -f "$sdk_staged" "$CLAUDE_SDK_EXECUTABLE_PATH"
  qoder_staged="$INSTALL_DIR/.xuanwu.qodercli.stage.$$"
  qoder_previous="$INSTALL_DIR/.xuanwu.qodercli.previous.$$"
  rm -rf "$qoder_staged" "$qoder_previous"
  cp -R "$tmp/xuanwu.qodercli" "$qoder_staged"
  if [ -e "$QODERCLI_RUNTIME_PATH" ]; then mv "$QODERCLI_RUNTIME_PATH" "$qoder_previous"; fi
  if ! mv "$qoder_staged" "$QODERCLI_RUNTIME_PATH"; then
    [ -e "$qoder_previous" ] && mv "$qoder_previous" "$QODERCLI_RUNTIME_PATH"
    fail "could not install Qoder CLI runtime"
  fi
  [ -e "$qoder_previous" ] && rm -rf "$qoder_previous"
  pi_policy_staged="$INSTALL_DIR/.xuanwu.pi-policy-extension.ts.stage.$$"
  install -m 0644 "$tmp/xuanwu.pi-policy-extension.ts" "$pi_policy_staged"
  mv -f "$pi_policy_staged" "$PI_POLICY_EXTENSION_PATH"
  local plugins_staged plugins_previous
  if [ -d "$tmp/xuanwu.source-plugins" ]; then
    plugins_staged="$INSTALL_DIR/.xuanwu.source-plugins.stage.$$"
    plugins_previous="$INSTALL_DIR/.xuanwu.source-plugins.previous.$$"
    cp -R "$tmp/xuanwu.source-plugins" "$plugins_staged"
    if [ -e "$BIN_PATH.source-plugins" ]; then mv "$BIN_PATH.source-plugins" "$plugins_previous"; fi
    if ! mv "$plugins_staged" "$BIN_PATH.source-plugins"; then
      [ -e "$plugins_previous" ] && mv "$plugins_previous" "$BIN_PATH.source-plugins"
      fail "could not install source plugins"
    fi
    if [ -e "$plugins_previous" ]; then rm -rf "$plugins_previous"; fi
  else
    # 装回不带来源插件的旧版本时一并去掉，免得旧二进制旁边留着新版本的插件。
    rm -rf "$BIN_PATH.source-plugins"
  fi
  # 只有 macOS 包带通知程序；装回没有它的旧版本时一并去掉。
  rm -rf "$BIN_PATH.notifier"
  if [ -d "$tmp/xuanwu.notifier" ]; then cp -R "$tmp/xuanwu.notifier" "$BIN_PATH.notifier"; fi
  staged="$INSTALL_DIR/.xuanwu.stage.$$"
  install -m 0755 "$tmp/xuanwu" "$staged"
  mv -f "$staged" "$BIN_PATH"
  if [ -f "$tmp/daemon.sh" ]; then
    daemon_staged="$INSTALL_DIR/.xuanwu-daemon.stage.$$"
    install -m 0755 "$tmp/daemon.sh" "$daemon_staged"
    mv -f "$daemon_staged" "$DAEMON_PATH"
  fi
  if [ -f "$tmp/install-release.sh" ]; then
    installer_staged="$INSTALL_DIR/.xuanwu-install.stage.$$"
    install -m 0755 "$tmp/install-release.sh" "$installer_staged"
    mv -f "$installer_staged" "$INSTALLER_PATH"
  fi
  if [ -f "$tmp/update-release.sh" ]; then
    updater_staged="$INSTALL_DIR/.xuanwu-update.stage.$$"
    install -m 0755 "$tmp/update-release.sh" "$updater_staged"
    mv -f "$updater_staged" "$UPDATER_PATH"
  fi
  if [ -d "$tmp/web" ]; then
    rm -rf "$STATE_DIR/web"
    mkdir -p "$STATE_DIR"
    cp -R "$tmp/web" "$STATE_DIR/web"
  fi
  if [ -d "$tmp/pi-coding-agent" ]; then
    rm -rf "$STATE_DIR/pi-coding-agent"
    cp -R "$tmp/pi-coding-agent" "$STATE_DIR/pi-coding-agent"
  fi
  if [ -f "$tmp/photon_rs_bg.wasm" ]; then
    cp "$tmp/photon_rs_bg.wasm" "$INSTALL_DIR/photon_rs_bg.wasm"
  fi
  log "installed binary: $BIN_PATH"
}

wait_until_ready() {
  local url="$1"
  for _ in {1..120}; do
    if curl -fsS "$url/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

write_macos_plists() {
  local web_plist="$1" core_plist="$2" agentic_plist="$3" updater_plist="$4" codex_cmd="$5"
  cat > "$web_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$WEB_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$BIN_PATH")</string>
    <string>serve</string>
    <string>--role</string>
    <string>web</string>
    <string>--addr</string>
    <string>$(xml_escape "$ADDR")</string>
    <string>--core-addr</string>
    <string>$(xml_escape "$CORE_ADDR")</string>
    <string>--web-dir</string>
    <string>$(xml_escape "$STATE_DIR/web")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
    <key>PATH</key>
    <string>$(xml_escape "$PATH_VALUE")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.web.out.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.web.err.log")</string>
</dict>
</plist>
PLIST

  cat > "$core_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$CORE_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$BIN_PATH")</string>
    <string>serve</string>
    <string>--role</string>
    <string>core</string>
    <string>--addr</string>
    <string>$(xml_escape "$CORE_ADDR")</string>
    <string>--agentic-addr</string>
    <string>$(xml_escape "$AGENTIC_ADDR")</string>
    <string>--state-dir</string>
    <string>$(xml_escape "$STATE_DIR")</string>
    <string>--db</string>
    <string>$(xml_escape "$DB_PATH")</string>
    <string>--auth-token-file</string>
    <string>$(xml_escape "$AUTH_TOKEN_FILE")</string>
    <string>--codex-cmd</string>
    <string>$(xml_escape "$codex_cmd")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
    <key>PATH</key>
    <string>$(xml_escape "$PATH_VALUE")</string>
    <key>PI_PACKAGE_DIR</key>
    <string>$(xml_escape "$STATE_DIR/pi-coding-agent")</string>
    <key>XUANWU_CODEX_SERVER_MODE</key>
    <string>$(xml_escape "$CODEX_SERVER_MODE")</string>
    <key>XUANWU_CODEX_APP_CMD</key>
    <string>$(xml_escape "$CODEX_APP_CMD")</string>
    <key>XUANWU_CLAUDE_MODE</key>
    <string>$(xml_escape "$CLAUDE_MODE")</string>
    <key>XUANWU_CLAUDE_AUTH_MODE</key>
    <string>$(xml_escape "$CLAUDE_AUTH_MODE")</string>
    <key>XUANWU_CLAUDE_API_BASE_URL</key>
    <string>$(xml_escape "$CLAUDE_API_BASE_URL")</string>
    <key>XUANWU_CLAUDE_API_PATH</key>
    <string>$(xml_escape "$CLAUDE_API_PATH")</string>
    <key>XUANWU_CLAUDE_API_KEY_FILE</key>
    <string>$(xml_escape "$CLAUDE_API_KEY_FILE")</string>
    <key>XUANWU_CLAUDE_PLATFORM_CONFIG_DIR</key>
    <string>$(xml_escape "$CLAUDE_PLATFORM_CONFIG_DIR")</string>
    <key>XUANWU_CLAUDE_PLATFORM_PROFILE</key>
    <string>$(xml_escape "$CLAUDE_PLATFORM_PROFILE")</string>
    <key>XUANWU_QODER_CMD</key>
    <string>$(xml_escape "$QODERCLI_EXECUTABLE_PATH")</string>
    <key>XUANWU_QODER_AUTH_MODE</key>
    <string>$(xml_escape "$QODER_AUTH_MODE")</string>
    <key>XUANWU_QODER_CONFIG_DIR</key>
    <string>$(xml_escape "$QODER_CONFIG_DIR")</string>
    <key>XUANWU_QODER_CREDENTIAL_REF</key>
    <string>$(xml_escape "$QODER_CREDENTIAL_REF")</string>
    <key>XUANWU_QODER_MODEL</key>
    <string>$(xml_escape "$QODER_MODEL")</string>
    <key>XUANWU_PI_CHAT_TOOL_SURFACE</key>
    <string>$(xml_escape "$PI_CHAT_TOOL_SURFACE")</string>
    <key>XUANWU_RELEASE_INSTALL</key>
    <string>1</string>
    <key>XUANWU_REPO</key>
    <string>$(xml_escape "$REPO")</string>
    <key>XUANWU_INSTALL_DIR</key>
    <string>$(xml_escape "$INSTALL_DIR")</string>
    <key>XUANWU_UPDATER_PATH</key>
    <string>$(xml_escape "$UPDATER_PATH")</string>
    <key>XUANWU_LAUNCHD_LABEL</key>
    <string>$(xml_escape "$LABEL")</string>
    <key>XUANWU_SERVICE_NAME</key>
    <string>$(xml_escape "$SERVICE_NAME")</string>
    <key>XUANWU_MANAGED_EXECUTION</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.out.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.err.log")</string>
</dict>
</plist>
PLIST

  cat > "$agentic_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$AGENTIC_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$BIN_PATH")</string>
    <string>serve</string>
    <string>--role</string>
    <string>agentic</string>
    <string>--addr</string>
    <string>$(xml_escape "$AGENTIC_ADDR")</string>
    <string>--state-dir</string>
    <string>$(xml_escape "$STATE_DIR")</string>
    <string>--db</string>
    <string>$(xml_escape "$DB_PATH")</string>
    <string>--auth-token-file</string>
    <string>$(xml_escape "$AUTH_TOKEN_FILE")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>$(xml_escape "$HOME")</string>
    <key>PATH</key>
    <string>$(xml_escape "$PATH_VALUE")</string>
    <key>PI_PACKAGE_DIR</key>
    <string>$(xml_escape "$STATE_DIR/pi-coding-agent")</string>
    <key>XUANWU_MANAGED_EXECUTION</key>
    <string>1</string>
    <key>XUANWU_CORE_ADDR</key>
    <string>$(xml_escape "$CORE_ADDR")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.agentic.out.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_DIR/launchd.agentic.err.log")</string>
</dict>
</plist>
PLIST

  cat > "$updater_plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$UPDATER_LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$UPDATER_PATH")</string>
    <string>apply-pending</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>$(xml_escape "$HOME")</string>
    <key>PATH</key><string>$(xml_escape "$PATH_VALUE")</string>
    <key>XUANWU_REPO</key><string>$(xml_escape "$REPO")</string>
    <key>XUANWU_VERIFY_ATTESTATION</key><string>$(xml_escape "$VERIFY_ATTESTATION")</string>
    <key>XUANWU_ADDR</key><string>$(xml_escape "$ADDR")</string>
    <key>XUANWU_CORE_ADDR</key><string>$(xml_escape "$CORE_ADDR")</string>
    <key>XUANWU_AGENTIC_ADDR</key><string>$(xml_escape "$AGENTIC_ADDR")</string>
    <key>XUANWU_LAUNCHD_LABEL</key><string>$(xml_escape "$LABEL")</string>
    <key>XUANWU_SERVICE_NAME</key><string>$(xml_escape "$SERVICE_NAME")</string>
    <key>XUANWU_INSTALL_DIR</key><string>$(xml_escape "$INSTALL_DIR")</string>
    <key>XUANWU_STATE_DIR</key><string>$(xml_escape "$STATE_DIR")</string>
    <key>XUANWU_LOG_DIR</key><string>$(xml_escape "$LOG_DIR")</string>
    <key>XUANWU_BACKUP_DIR</key><string>$(xml_escape "$BACKUP_DIR")</string>
    <key>XUANWU_DB</key><string>$(xml_escape "$DB_PATH")</string>
    <key>XUANWU_AUTH_TOKEN_FILE</key><string>$(xml_escape "$AUTH_TOKEN_FILE")</string>
    <key>XUANWU_PATH</key><string>$(xml_escape "$PATH_VALUE")</string>
    <key>XUANWU_CODEX_CMD</key><string>$(xml_escape "$codex_cmd")</string>
    <key>XUANWU_CODEX_SERVER_MODE</key><string>$(xml_escape "$CODEX_SERVER_MODE")</string>
    <key>XUANWU_CODEX_APP_CMD</key><string>$(xml_escape "$CODEX_APP_CMD")</string>
    <key>XUANWU_CLAUDE_MODE</key><string>$(xml_escape "$CLAUDE_MODE")</string>
    <key>XUANWU_CLAUDE_AUTH_MODE</key><string>$(xml_escape "$CLAUDE_AUTH_MODE")</string>
    <key>XUANWU_CLAUDE_API_BASE_URL</key><string>$(xml_escape "$CLAUDE_API_BASE_URL")</string>
    <key>XUANWU_CLAUDE_API_PATH</key><string>$(xml_escape "$CLAUDE_API_PATH")</string>
    <key>XUANWU_CLAUDE_API_KEY_FILE</key><string>$(xml_escape "$CLAUDE_API_KEY_FILE")</string>
    <key>XUANWU_CLAUDE_PLATFORM_CONFIG_DIR</key><string>$(xml_escape "$CLAUDE_PLATFORM_CONFIG_DIR")</string>
    <key>XUANWU_CLAUDE_PLATFORM_PROFILE</key><string>$(xml_escape "$CLAUDE_PLATFORM_PROFILE")</string>
    <key>XUANWU_QODER_AUTH_MODE</key><string>$(xml_escape "$QODER_AUTH_MODE")</string>
    <key>XUANWU_QODER_CONFIG_DIR</key><string>$(xml_escape "$QODER_CONFIG_DIR")</string>
    <key>XUANWU_QODER_CREDENTIAL_REF</key><string>$(xml_escape "$QODER_CREDENTIAL_REF")</string>
    <key>XUANWU_QODER_MODEL</key><string>$(xml_escape "$QODER_MODEL")</string>
    <key>XUANWU_PI_CHAT_TOOL_SURFACE</key><string>$(xml_escape "$PI_CHAT_TOOL_SURFACE")</string>
    <key>XUANWU_RELEASE_INSTALL</key><string>1</string>
    <key>XUANWU_UPDATER_PATH</key><string>$(xml_escape "$UPDATER_PATH")</string>
    <key>XUANWU_UPDATER_ACTIVE</key><string>1</string>
  </dict>
  <key>RunAtLoad</key><false/>
  <key>KeepAlive</key><false/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG_DIR/launchd.updater.out.log")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG_DIR/launchd.updater.err.log")</string>
</dict>
</plist>
PLIST
}

auth_token_file_systemd_args() {
  if [ -n "$AUTH_TOKEN_FILE" ]; then
    printf ' --auth-token-file %q' "$AUTH_TOKEN_FILE"
  fi
}

generate_auth_token() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 32 | tr -d '\n'
    return
  fi
  if [ -r /dev/urandom ] && command -v od >/dev/null 2>&1; then
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
    return
  fi
  fail "cannot generate remote access token: install openssl or provide XUANWU_AUTH_TOKEN"
}

ensure_auth_token_file() {
  mkdir -p "$(dirname "$AUTH_TOKEN_FILE")"
  umask 077
  if [ -n "$AUTH_TOKEN" ]; then
    printf '%s\n' "$AUTH_TOKEN" > "$AUTH_TOKEN_FILE"
  elif [ ! -s "$AUTH_TOKEN_FILE" ]; then
    generate_auth_token > "$AUTH_TOKEN_FILE"
    printf '\n' >> "$AUTH_TOKEN_FILE"
    AUTH_TOKEN_CREATED=1
  fi
  chmod 600 "$AUTH_TOKEN_FILE"
}

print_auth_token_guidance() {
  log "remote access token file: $AUTH_TOKEN_FILE"
  if [ "$AUTH_TOKEN_CREATED" = "1" ] && [ -t 1 ]; then
    printf '[install] remote access token (shown once): %s\n' "$(tr -d '\n' < "$AUTH_TOKEN_FILE")"
  elif [ "$AUTH_TOKEN_CREATED" = "1" ]; then
    log "remote access token generated; value hidden because output is not an interactive terminal"
  else
    log "existing or explicitly configured remote access token preserved"
  fi
  printf '[install] read later: cat %q\n' "$AUTH_TOKEN_FILE"
}

# 一键登录：链接的 hash 里带 token（不会发到服务端），页面收下后立即从地址栏抹掉。
open_command() {
  local cmd="$BIN_PATH open"
  case ":$PATH:" in
    *":$INSTALL_DIR:"*) cmd="xuanwu open" ;;
  esac
  [ "$(service_url "$ADDR")" = "http://127.0.0.1:3008" ] || cmd="$cmd --addr $(service_url "$ADDR")"
  [ "$AUTH_TOKEN_FILE" = "$HOME/.local/state/xuanwu/auth_token" ] || cmd="XUANWU_AUTH_TOKEN_FILE=$(printf '%q' "$AUTH_TOKEN_FILE") $cmd"
  printf '%s' "$cmd"
}

open_browser_hint() {
  case ":$PATH:" in
    *":$INSTALL_DIR:"*) ;;
    *) warn "$INSTALL_DIR is not in PATH; add it to use the short 'xuanwu' command" ;;
  esac
  log "open Xuanwu in your browser any time (logs in automatically): $(open_command)"
  if [ -t 1 ] && [ "${XUANWU_NO_BROWSER:-0}" != "1" ]; then
    XUANWU_ADDR="$(service_url "$ADDR")" XUANWU_AUTH_TOKEN_FILE="$AUTH_TOKEN_FILE" "$BIN_PATH" open || true
  fi
}

installed_skill_dirs() {
  local codex_dir="${XUANWU_CODEX_SKILLS_DIR:-${CODEX_HOME:-$HOME/.codex}/skills}/xuanwu"
  local claude_dir="${XUANWU_CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}/xuanwu"
  local dirs=()
  case "$AGENT_SKILL_TARGET" in
    codex) dirs=("$codex_dir") ;;
    claude) dirs=("$claude_dir") ;;
    all) dirs=("$codex_dir" "$claude_dir") ;;
  esac
  local found=() dir
  for dir in "${dirs[@]+"${dirs[@]}"}"; do
    [ -f "$dir/SKILL.md" ] && found+=("$dir")
  done
  if [ "${#found[@]}" -eq 0 ]; then printf 'none'; return; fi
  (IFS=,; printf '%s' "${found[*]}")
}

# 可选的第三方工具（docs/agent-install.md 第 1 步让用户先选）。来源与 backend-ts 里页面一键安装用的一致；
# 都装到 ~/.local，不需要 sudo。装不上只提示，不影响玄武本身。
tool_path() {
  PATH="$PATH:$HOME/.local/bin" command -v "$1" 2>/dev/null || true
}

# 第三方安装程序只拿到基本环境，不带 token 和 API Key；stdin 关掉，免得读走 `curl | bash` 剩下的脚本。
run_tool_installer() {
  local clean=("PATH=$PATH" "HOME=$HOME") name
  for name in LANG TMPDIR HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy; do
    [ -n "${!name:-}" ] && clean+=("$name=${!name}")
  done
  env -i "${clean[@]}" "$@" </dev/null
}

install_tool_script() {
  local url="$1" dir status=0
  shift
  dir="$(mktemp -d)"
  # 下载完整再执行，断线时不会跑半截脚本。
  if curl -fsSL --proto '=https' --max-time 60 -o "$dir/install.sh" "$url" && [ "$(head -c 2 "$dir/install.sh")" = "#!" ]; then
    run_tool_installer "$@" /bin/sh "$dir/install.sh" || status=$?
  else
    status=1
  fi
  rm -rf "$dir"
  return "$status"
}

install_tool() {
  case "$1" in
    dws) install_tool_script https://raw.githubusercontent.com/DingTalk-Real-AI/dingtalk-workspace-cli/main/scripts/install.sh DWS_NO_SKILLS=1 ;;
    herdr) install_tool_script https://herdr.dev/install.sh ;;
    lark-cli)
      command -v npm >/dev/null 2>&1 || { warn "lark-cli needs Node.js (npm); install it from https://nodejs.org/ first"; return 1; }
      run_tool_installer npm install -g --prefix "$HOME/.local" --no-fund --no-audit --allow-scripts=@larksuite/cli @larksuite/cli@latest ;;
  esac
}

install_optional_tools() {
  local tool
  for tool in ${INSTALL_TOOLS//,/ }; do
    if [ -n "$(tool_path "$tool")" ]; then log "$tool is already installed"; continue; fi
    log "installing $tool"
    if install_tool "$tool" && [ -n "$(tool_path "$tool")" ]; then
      log "$tool installed: $(tool_path "$tool")"
    else
      TOOLS_FAILED="$TOOLS_FAILED $tool"
      warn "$tool was not installed; Xuanwu works without it, and you can install it later from the setup page"
    fi
  done
}

tools_summary() {
  local tool state out=""
  for tool in dws lark-cli herdr; do
    state=missing
    case "$TOOLS_FAILED " in *" $tool "*) state=failed ;; esac
    [ -n "$(tool_path "$tool")" ] && state=ok
    out="$out${out:+,}$tool:$state"
  done
  printf '%s' "$out"
}

# 给代装的 agent 一行固定格式的结果（docs/agent-install.md 按它判断成败），不含 token。
print_install_result() {
  local path_ok=yes linger=yes
  case ":$PATH:" in *":$INSTALL_DIR:"*) ;; *) path_ok=no ;; esac
  [ "$LINGER_MISSING" = "1" ] && linger=no
  printf '[install] RESULT status=ok version=%s url=%s/ bin=%s path_ok=%s linger=%s skill=%s tools=%s token_file=%s\n' \
    "$RESOLVED_VERSION" "$(service_url "$ADDR")" "$BIN_PATH" "$path_ok" "$linger" "$(installed_skill_dirs)" "$(tools_summary)" "$AUTH_TOKEN_FILE"
  if [ ! -t 1 ]; then
    log "next: sign in by running '$(open_command)' on this machine, then follow the setup steps in the browser"
  fi
}

write_claude_api_key_file() {
  if [ "$CLAUDE_AUTH_MODE" = "environment" ] && [ -n "$CLAUDE_API_KEY" ]; then
    mkdir -p "$(dirname "$CLAUDE_API_KEY_FILE")"
    umask 077
    printf '%s\n' "$CLAUDE_API_KEY" > "$CLAUDE_API_KEY_FILE"
    chmod 600 "$CLAUDE_API_KEY_FILE"
  fi
}

install_macos_launchd() {
  local codex_cmd web_plist core_plist agentic_plist updater_plist legacy_plist domain web_url core_url agentic_url
  codex_cmd="$(resolve_codex_cmd)"
  web_plist="$HOME/Library/LaunchAgents/$WEB_LABEL.plist"
  core_plist="$HOME/Library/LaunchAgents/$CORE_LABEL.plist"
  agentic_plist="$HOME/Library/LaunchAgents/$AGENTIC_LABEL.plist"
  updater_plist="$HOME/Library/LaunchAgents/$UPDATER_LABEL.plist"
  legacy_plist="$HOME/Library/LaunchAgents/$LABEL.plist"
  domain="gui/$(id -u)"
  mkdir -p "$HOME/Library/LaunchAgents"
  write_macos_plists "$web_plist" "$core_plist" "$agentic_plist" "$updater_plist" "$codex_cmd"
  plutil -lint "$web_plist" >/dev/null
  plutil -lint "$core_plist" >/dev/null
  plutil -lint "$agentic_plist" >/dev/null
  plutil -lint "$updater_plist" >/dev/null
  launchctl enable "$domain/$UPDATER_LABEL" >/dev/null 2>&1 || true
  if [ "${XUANWU_UPDATER_ACTIVE:-}" != "1" ]; then
    launchctl bootout "$domain/$UPDATER_LABEL" >/dev/null 2>&1 || true
    launchctl bootstrap "$domain" "$updater_plist"
  elif ! launchctl print "$domain/$UPDATER_LABEL" >/dev/null 2>&1; then
    launchctl bootstrap "$domain" "$updater_plist"
  fi
  launchctl bootout "$domain/$LABEL" >/dev/null 2>&1 || launchctl bootout "$domain" "$legacy_plist" >/dev/null 2>&1 || true
  launchctl bootout "$domain/$WEB_LABEL" >/dev/null 2>&1 || true
  launchctl bootout "$domain/$CORE_LABEL" >/dev/null 2>&1 || true
  launchctl bootout "$domain/$AGENTIC_LABEL" >/dev/null 2>&1 || true
  launchctl enable "$domain/$CORE_LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "$domain" "$core_plist"
  launchctl kickstart -k "$domain/$CORE_LABEL"
  core_url="$(service_url "$CORE_ADDR")"
  wait_until_ready "$core_url" || fail "Core did not become ready at $core_url"
  launchctl enable "$domain/$AGENTIC_LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "$domain" "$agentic_plist"
  launchctl kickstart -k "$domain/$AGENTIC_LABEL"
  agentic_url="$(service_url "$AGENTIC_ADDR")"
  wait_until_ready "$agentic_url" || fail "Agentic Worker did not become ready at $agentic_url"
  launchctl enable "$domain/$WEB_LABEL" >/dev/null 2>&1 || true
  launchctl bootstrap "$domain" "$web_plist"
  launchctl kickstart -k "$domain/$WEB_LABEL"
  web_url="$(service_url "$ADDR")"
  wait_until_ready "$web_url" || fail "Web did not become ready at $web_url"
  log "launchd services installed: $web_plist $core_plist $agentic_plist $updater_plist"
}

# 没有 linger 时服务照样能装能用，只是退出登录后会停；有的发行版要 sudo 才能开，这时提示命令而不是让安装失败。
ensure_user_linger() {
  if [ "$(loginctl show-user "$USER" --property=Linger --value 2>/dev/null || true)" = "yes" ]; then
    return 0
  fi
  if loginctl enable-linger "$USER" >/dev/null 2>&1; then
    return 0
  fi
  LINGER_MISSING=1
  warn "could not enable user linger; Xuanwu keeps running while you are logged in but stops after logout"
  warn "to keep it running after logout, run once: sudo loginctl enable-linger $USER"
}

install_linux_systemd() {
  local codex_cmd unit_dir web_unit core_unit agentic_unit updater_unit web_url core_url agentic_url
  require_cmd systemctl
  require_cmd loginctl
  ensure_user_linger
  codex_cmd="$(resolve_codex_cmd)"
  unit_dir="$HOME/.config/systemd/user"
  web_unit="$unit_dir/$SERVICE_NAME-web.service"
  core_unit="$unit_dir/$SERVICE_NAME-core.service"
  agentic_unit="$unit_dir/$SERVICE_NAME-agentic.service"
  updater_unit="$unit_dir/$SERVICE_NAME-updater.service"
  mkdir -p "$unit_dir"
  cat > "$core_unit" <<UNIT
[Unit]
Description=Xuanwu Runner Core
After=network.target

[Service]
Type=simple
WorkingDirectory=$STATE_DIR
Environment=HOME=$HOME
Environment=PATH=$PATH_VALUE
Environment=PI_PACKAGE_DIR=$STATE_DIR/pi-coding-agent
Environment="XUANWU_CODEX_SERVER_MODE=$CODEX_SERVER_MODE"
Environment="XUANWU_CODEX_APP_CMD=$CODEX_APP_CMD"
Environment="XUANWU_CLAUDE_MODE=$CLAUDE_MODE"
Environment="XUANWU_CLAUDE_AUTH_MODE=$CLAUDE_AUTH_MODE"
Environment="XUANWU_CLAUDE_API_BASE_URL=$CLAUDE_API_BASE_URL"
Environment="XUANWU_CLAUDE_API_PATH=$CLAUDE_API_PATH"
Environment="XUANWU_CLAUDE_API_KEY_FILE=$CLAUDE_API_KEY_FILE"
Environment="XUANWU_CLAUDE_PLATFORM_CONFIG_DIR=$CLAUDE_PLATFORM_CONFIG_DIR"
Environment="XUANWU_CLAUDE_PLATFORM_PROFILE=$CLAUDE_PLATFORM_PROFILE"
Environment="XUANWU_QODER_CMD=$QODERCLI_EXECUTABLE_PATH"
Environment="XUANWU_QODER_AUTH_MODE=$QODER_AUTH_MODE"
Environment="XUANWU_QODER_CONFIG_DIR=$QODER_CONFIG_DIR"
Environment="XUANWU_QODER_CREDENTIAL_REF=$QODER_CREDENTIAL_REF"
Environment="XUANWU_QODER_MODEL=$QODER_MODEL"
Environment="XUANWU_PI_CHAT_TOOL_SURFACE=$PI_CHAT_TOOL_SURFACE"
Environment=XUANWU_RELEASE_INSTALL=1
Environment="XUANWU_REPO=$REPO"
Environment="XUANWU_INSTALL_DIR=$INSTALL_DIR"
Environment="XUANWU_UPDATER_PATH=$UPDATER_PATH"
Environment="XUANWU_SERVICE_NAME=$SERVICE_NAME"
Environment=XUANWU_MANAGED_EXECUTION=1
ExecStart=$BIN_PATH serve --role core --addr $CORE_ADDR --agentic-addr $AGENTIC_ADDR --state-dir $STATE_DIR --db $DB_PATH --codex-cmd $codex_cmd$(auth_token_file_systemd_args)
Restart=always
RestartSec=2
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT
  cat > "$updater_unit" <<UNIT
[Unit]
Description=Xuanwu Release Updater
After=network.target

[Service]
Type=oneshot
WorkingDirectory=$STATE_DIR
Environment=HOME=$HOME
Environment="PATH=$PATH_VALUE"
Environment="XUANWU_REPO=$REPO"
Environment="XUANWU_VERIFY_ATTESTATION=$VERIFY_ATTESTATION"
Environment="XUANWU_ADDR=$ADDR"
Environment="XUANWU_CORE_ADDR=$CORE_ADDR"
Environment="XUANWU_AGENTIC_ADDR=$AGENTIC_ADDR"
Environment="XUANWU_SERVICE_NAME=$SERVICE_NAME"
Environment="XUANWU_INSTALL_DIR=$INSTALL_DIR"
Environment="XUANWU_STATE_DIR=$STATE_DIR"
Environment="XUANWU_LOG_DIR=$LOG_DIR"
Environment="XUANWU_BACKUP_DIR=$BACKUP_DIR"
Environment="XUANWU_DB=$DB_PATH"
Environment="XUANWU_AUTH_TOKEN_FILE=$AUTH_TOKEN_FILE"
Environment="XUANWU_PATH=$PATH_VALUE"
Environment="XUANWU_CODEX_CMD=$codex_cmd"
Environment="XUANWU_CODEX_SERVER_MODE=$CODEX_SERVER_MODE"
Environment="XUANWU_CODEX_APP_CMD=$CODEX_APP_CMD"
Environment="XUANWU_CLAUDE_MODE=$CLAUDE_MODE"
Environment="XUANWU_CLAUDE_AUTH_MODE=$CLAUDE_AUTH_MODE"
Environment="XUANWU_CLAUDE_API_BASE_URL=$CLAUDE_API_BASE_URL"
Environment="XUANWU_CLAUDE_API_PATH=$CLAUDE_API_PATH"
Environment="XUANWU_CLAUDE_API_KEY_FILE=$CLAUDE_API_KEY_FILE"
Environment="XUANWU_CLAUDE_PLATFORM_CONFIG_DIR=$CLAUDE_PLATFORM_CONFIG_DIR"
Environment="XUANWU_CLAUDE_PLATFORM_PROFILE=$CLAUDE_PLATFORM_PROFILE"
Environment="XUANWU_QODER_AUTH_MODE=$QODER_AUTH_MODE"
Environment="XUANWU_QODER_CONFIG_DIR=$QODER_CONFIG_DIR"
Environment="XUANWU_QODER_CREDENTIAL_REF=$QODER_CREDENTIAL_REF"
Environment="XUANWU_QODER_MODEL=$QODER_MODEL"
Environment="XUANWU_PI_CHAT_TOOL_SURFACE=$PI_CHAT_TOOL_SURFACE"
Environment=XUANWU_RELEASE_INSTALL=1
Environment="XUANWU_UPDATER_PATH=$UPDATER_PATH"
Environment=XUANWU_UPDATER_ACTIVE=1
ExecStart=$UPDATER_PATH apply-pending
TimeoutStartSec=1800
UNIT
  cat > "$agentic_unit" <<UNIT
[Unit]
Description=Xuanwu Agentic Worker
After=$SERVICE_NAME-core.service

[Service]
Type=simple
WorkingDirectory=$STATE_DIR
Environment=HOME=$HOME
Environment=PATH=$PATH_VALUE
Environment=PI_PACKAGE_DIR=$STATE_DIR/pi-coding-agent
Environment=XUANWU_MANAGED_EXECUTION=1
Environment=XUANWU_CORE_ADDR=$CORE_ADDR
ExecStart=$BIN_PATH serve --role agentic --addr $AGENTIC_ADDR --state-dir $STATE_DIR --db $DB_PATH$(auth_token_file_systemd_args)
Restart=always
RestartSec=2
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT
  cat > "$web_unit" <<UNIT
[Unit]
Description=Xuanwu Web Gateway
After=$SERVICE_NAME-core.service $SERVICE_NAME-agentic.service

[Service]
Type=simple
WorkingDirectory=$STATE_DIR
Environment=HOME=$HOME
Environment=PATH=$PATH_VALUE
ExecStart=$BIN_PATH serve --role web --addr $ADDR --core-addr $CORE_ADDR --web-dir $STATE_DIR/web
Restart=always
RestartSec=2
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user disable --now "$SERVICE_NAME.service" >/dev/null 2>&1 || true
  systemctl --user enable --now "$SERVICE_NAME-core.service" "$SERVICE_NAME-agentic.service" "$SERVICE_NAME-web.service"
  systemctl --user restart "$SERVICE_NAME-core.service" "$SERVICE_NAME-agentic.service" "$SERVICE_NAME-web.service"
  core_url="$(service_url "$CORE_ADDR")"
  web_url="$(service_url "$ADDR")"
  agentic_url="$(service_url "$AGENTIC_ADDR")"
  wait_until_ready "$core_url" || fail "Core did not become ready at $core_url"
  wait_until_ready "$agentic_url" || fail "Agentic Worker did not become ready at $agentic_url"
  wait_until_ready "$web_url" || fail "Web did not become ready at $web_url"
  log "systemd user services installed: $web_unit $core_unit $agentic_unit $updater_unit"
}

main() {
  if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
    usage
    exit 0
  fi
  local os arch action=install requested_role="" confirmed=no arg
  for arg in "$@"; do
    case "$arg" in
      install) ;;
      node|--node) requested_role=node ;;
      hub) requested_role=hub ;;
      --yes) confirmed=yes ;;
      uninstall|--uninstall) action=uninstall ;;
      restore-old) action=restore-old ;;
      *) fail "不认识的选项：$arg" ;;
    esac
  done
  if [ -n "${XUANWU_PAIR:-}" ] && [ -z "$requested_role" ]; then requested_role=node; fi
  read -r os arch < <(detect_platform)
  if [ "$action" != install ]; then core_release; return; fi
  require_cmd curl
  require_cmd tar
  require_cmd awk
  if ! command -v sha256sum >/dev/null 2>&1; then require_cmd shasum; fi
  download_binary "$os" "$arch"
  ensure_auth_token_file
  write_claude_api_key_file
  install_optional_tools
  case "$os" in
    darwin) install_macos_launchd ;;
    linux) install_linux_systemd ;;
  esac
  audit applied
  trap - ERR
  log "ready: $(service_url "$ADDR")/"
  log "data: $STATE_DIR"
  case "$(tools_summary)" in
    *missing*|*failed*) log "optional tools: $(tools_summary) — dws (DingTalk), lark-cli (Feishu), herdr (Claude terminal); the setup page can install them" ;;
  esac
  print_auth_token_guidance
  open_browser_hint
  print_install_result
}

main "$@"
