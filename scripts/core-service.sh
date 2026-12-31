#!/usr/bin/env bash
# 新玄武的常驻服务（macOS 用 launchd，Linux 用 systemd 用户服务）。
#   scripts/core-service.sh install hub          装上或更新玄武本体，网页在 http://127.0.0.1:3570
#   XUANWU_PAIR='…' scripts/core-service.sh install node   让这台电脑给玄武干活；以后更新不用再带 XUANWU_PAIR
#   安装时带上 XUANWU_LAN_IP、XUANWU_RELEASE_VERIFIERS 就写进服务，以后更新接着用；带空的就是去掉
#   scripts/core-service.sh stop hub|node        停掉，也不再开机自启；数据都留着
#   scripts/core-service.sh status
#   scripts/core-service.sh retire-old           停掉这台上的老玄武，数据和安装文件都留着
#   scripts/core-service.sh restore-old          把老玄武开回来
#   XUANWU_BUN=/绝对路径/bun 可指定本次安装所用的运行时，默认优先用专属 Bun
# 装的是当前提交的代码，放在 ~/.xuanwu/core-app，跟工作区分开。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$ROOT/scripts/assert-external-deploy-context.sh"
APP="$HOME/.xuanwu/core-app"
LOGS="$HOME/.xuanwu/logs"
MAC=; [ "$(uname)" = Darwin ] && MAC=1
WATCH=xuanwu-core-health
DOMAIN="gui/$(id -u)"
AGENTS="$HOME/Library/LaunchAgents"
UNITS="$HOME/.config/systemd/user"
OLD_LABELS=(com.xiaobei.xuanwu.web com.xiaobei.xuanwu.agentic com.xiaobei.xuanwu.core com.xiaobei.xuanwu)
say() { printf '[core] %s\n' "$*"; }
die() { printf '[core] %s\n' "$*" >&2; exit 1; }
name_of() { case "${1:-}" in hub) echo xuanwu-core ;; node) echo xuanwu-core-node ;; *) die "要写 hub 或 node" ;; esac; }
xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
service_env() { # 服务里要留着的设置：这次带了就用这次的（带空的就是去掉），没带就照原来的服务文件，$2 是老玄武的
  local key value file
  for key in XUANWU_FCM_SERVICE_ACCOUNT_FILE XUANWU_LAN_IP XUANWU_RELEASE_VERIFIERS; do
    value="${!key-}"
    if [ -z "${!key+x}" ]; then
      if [ -z "$MAC" ]; then grep -E "^Environment=[\"']?$key=" "$1" 2>/dev/null | tail -n 1 || true; continue; fi
      for file in "$1" "${2:-}"; do
        if [ -f "$file" ] && value="$(plutil -extract "EnvironmentVariables.$key" raw -expect string -o - "$file" 2>/dev/null)"; then break; fi
        value=""
      done
    fi
    [ -n "$value" ] || continue
    value="$(printf '%s' "$value" | tr '\n' ' ')"
    if [ -n "$MAC" ]; then printf '<key>%s</key><string>%s</string>\n' "$key" "$(xml "$value")"
    else printf 'Environment="%s=%s"\n' "$key" "$(printf '%s' "$value" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g')"; fi
  done
}
unload() { # 停掉一个 launchd 服务，等它真的退出
  launchctl bootout "$DOMAIN/$1" >/dev/null 2>&1 || true
  for _ in {1..120}; do launchctl print "$DOMAIN/$1" >/dev/null 2>&1 || return 0; sleep 0.25; done
  die "$1 停不下来"
}
load() { # 刚停完马上装，launchd 有时会说忙，多试几次
  launchctl enable "$DOMAIN/$1"
  for _ in {1..20}; do launchctl bootstrap "$DOMAIN" "$AGENTS/$1.plist" 2>/dev/null && return 0; sleep 0.5; done
  launchctl bootstrap "$DOMAIN" "$AGENTS/$1.plist"
}

copy_code() {
  local bun="$1" new="$APP.new"
  # 网页和桌宠共用 Markdown 渲染器，Bun 在服务启动后才会打包网页。
  local paths=(backend-ts docs/design-system scripts/agent-hooks skills
    desktop/pet/web/markdown.js desktop/pet/web/markdown.d.ts desktop/pet/web/vendor)
  if [ -n "${MAC:-}" ]; then paths+=(scripts/core-health-watch.sh); fi
  git -C "$ROOT" diff --quiet HEAD -- "${paths[@]}" || say "注意：没提交的改动不会装上去"
  rm -rf "$new"; mkdir -p "$new"
  git -C "$ROOT" archive HEAD "${paths[@]}" | tar -x -C "$new"
  git -C "$ROOT" rev-parse --short HEAD > "$new/COMMIT"
  (cd "$new/backend-ts" && "$bun" install --frozen-lockfile --production >/dev/null) || die "依赖没装上"
}
free_port() { # 口被别的占着的话，下面会把别人当成自己开起来了
  [ "$1" != hub ] || ! curl -q --noproxy '*' -s -m 2 http://127.0.0.1:3570/ >/dev/null || die "3570 已经有别的程序在用，先关掉它"
}
swap_code() { rm -rf "$APP.old"; if [ -d "$APP" ]; then mv "$APP" "$APP.old"; fi; mv "$APP.new" "$APP"; }

install_watch() {
  local plist="$AGENTS/$WATCH.plist"
  cat > "$plist" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$WATCH</string>
<key>ProgramArguments</key><array>
<string>/bin/bash</string><string>$(xml "$APP/scripts/core-health-watch.sh")</string>
</array>
<key>StartInterval</key><integer>15</integer>
</dict></plist>
XML
  plutil -lint "$plist" >/dev/null
  load "$WATCH"
}

install() {
  local kind="$1" name bun script args=() env old="" service_path
  name="$(name_of "$kind")"
  # 专属运行时不改全局 Bun。显式指定的路径失效时在停旧服务之前报错。
  bun="${XUANWU_BUN:-$HOME/.xuanwu/runtime/bun-1.5.0/bin/bun}"
  if [ -z "${XUANWU_BUN:-}" ] && [ ! -e "$bun" ]; then bun="$(command -v bun)" || die "没有 bun"; fi
  [[ "$bun" = /* && -f "$bun" && -x "$bun" && "$bun" != *:* && "$bun" != *$'\n'* ]] || die "XUANWU_BUN 必须是可执行文件的绝对路径"
  service_path="$(dirname "$bun"):$PATH"
  mkdir -p "$LOGS"
  if [ "$kind" = hub ]; then
    script=src/core/web/main.ts; args=(--real)
    # 老玄武配过锁屏提醒的话，接着用那一份。
    old="$AGENTS/com.xiaobei.xuanwu.core.plist"
  else
    script=src/core/packages/node/main.ts
    if [ -n "${XUANWU_PAIR:-}" ]; then
      (umask 077; mkdir -p "$HOME/.xuanwu/core-node"
        "$bun" -e 'const m=/^xuanwu:\/\/pair\?hub=(https?:\/\/[^&]+)&token=([\w-]+)$/.exec(process.env.XUANWU_PAIR); if(!m) process.exit(1); console.log(JSON.stringify({hub:m[1],token:m[2]}))' > "$HOME/.xuanwu/core-node/node.json") || die "XUANWU_PAIR 没写对，从玄武网页的“设备”里重新拿"
    fi
    [ -s "$HOME/.xuanwu/core-node/node.json" ] || die "还没配过，带上 XUANWU_PAIR 再来一次"
  fi
  copy_code "$bun"
  if [ -n "$MAC" ]; then
    if [ "$kind" = hub ]; then unload "$WATCH"; fi
    unload "$name"; free_port "$kind"; swap_code; mkdir -p "$AGENTS"
    [ ! -f "$LOGS/$name.log" ] || mv "$LOGS/$name.log" "$LOGS/$name.log.old"
    env="$(service_env "$AGENTS/$name.plist" "$old")" # 下面会把文件清空，先读出来
    { cat <<XML
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$name</string>
<key>ProgramArguments</key><array>
XML
      for one in "$bun" run "$script" ${args[@]+"${args[@]}"}; do echo "<string>$(xml "$one")</string>"; done
      cat <<XML
</array>
<key>WorkingDirectory</key><string>$(xml "$APP/backend-ts")</string>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>$(xml "$service_path")</string>
<key>LANG</key><string>en_US.UTF-8</string>
XML
      echo "$env"
      cat <<XML
</dict>
<key>ProcessType</key><string>Interactive</string>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>ExitTimeOut</key><integer>20</integer>
<key>StandardOutPath</key><string>$(xml "$LOGS/$name.log")</string>
<key>StandardErrorPath</key><string>$(xml "$LOGS/$name.log")</string>
</dict></plist>
XML
    } > "$AGENTS/$name.plist"
    plutil -lint "$AGENTS/$name.plist" >/dev/null
    load "$name"
  else
    systemctl --user stop "$name" 2>/dev/null || true; free_port "$kind"; swap_code; mkdir -p "$UNITS"
    env="$(service_env "$UNITS/$name.service")"
    cat > "$UNITS/$name.service" <<UNIT
[Unit]
Description=Xuanwu $kind (core)
After=network-online.target
[Service]
WorkingDirectory=$APP/backend-ts
ExecStart="$bun" run $script ${args[*]-}
Environment="PATH=$service_path"
$env
Restart=on-failure
RestartSec=10
TimeoutStopSec=20
[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable --now "$name" >/dev/null 2>&1
  fi
  # 玄武靠它知道主人自己的 Codex、Claude、agy 在哪干活。装不上不耽误别的。
  if command -v node >/dev/null; then say "$(node "$APP/scripts/agent-hooks/install.mjs" --local 2>&1 || true)"; else say "没有 node，看不到你自己开的 Codex、Claude、agy 会话"; fi
  check "$kind"
  if [ -n "$MAC" ] && [ "$kind" = hub ]; then install_watch; fi
}

check() {
  if [ "$1" = hub ]; then
    for _ in {1..240}; do curl -q --noproxy '*' -fsS -m 2 http://127.0.0.1:3570/api/alive >/dev/null 2>&1 && { say "开起来了（$(cat "$APP/COMMIT")），网页 http://127.0.0.1:3570"; return; }; sleep 0.5; done
  else
    # 每次启动单独有一行“连上了”，看的是装完以后新出来的。
    for _ in {1..120}; do recent_log xuanwu-core-node | grep -q '"node.connected"' && { say "连上玄武了（$(cat "$APP/COMMIT")）"; return; }; sleep 0.5; done
  fi
  recent_log "$(name_of "$1")" | tail -20 >&2; die "等了很久还没起来，上面是日志；旧代码在 $APP.old"
}
recent_log() { if [ -n "$MAC" ]; then tail -n 5 "$LOGS/$1.log" 2>/dev/null || true; else journalctl --user -u "$1" --since "-70s" -o cat --no-pager 2>/dev/null || true; fi; }

case "${1:-}" in
  install) install "${2:-}" ;;
  stop)
    name="$(name_of "${2:-}")"
    if [ -n "$MAC" ]; then
      if [ "$name" = xuanwu-core ]; then unload "$WATCH"; launchctl disable "$DOMAIN/$WATCH"; fi
      unload "$name"; launchctl disable "$DOMAIN/$name"
    else systemctl --user disable --now "$name"; fi
    say "$name 停了" ;;
  status)
    for name in xuanwu-core xuanwu-core-node; do
      if [ -n "$MAC" ]; then launchctl print "$DOMAIN/$name" 2>/dev/null | grep -qE '^[[:space:]]*pid =' && say "$name 在跑" || say "$name 没在跑"
      else say "$name $(systemctl --user is-active "$name" 2>/dev/null || true)"; fi
    done ;;
  retire-old)
    if [ -n "$MAC" ]; then
      for label in "${OLD_LABELS[@]}"; do
        launchctl print "$DOMAIN/$label" >/dev/null 2>&1 || [ -f "$AGENTS/$label.plist" ] || continue
        launchctl disable "$DOMAIN/$label"; unload "$label"; say "停了 $label"
      done
      ! curl -s -m 2 http://127.0.0.1:3008/health >/dev/null || die "3008 还有人答话，老玄武没停干净"
    else systemctl --user disable --now xuanwu-node; fi
    say "老玄武停了，开机也不会自己起来。要开回来：scripts/core-service.sh restore-old" ;;
  restore-old)
    if [ -n "$MAC" ]; then
      for label in com.xiaobei.xuanwu.core com.xiaobei.xuanwu.agentic com.xiaobei.xuanwu.web; do [ ! -f "$AGENTS/$label.plist" ] || { load "$label"; say "开了 $label"; }; done
    else systemctl --user enable --now xuanwu-node; fi
    say "钉钉不能两边一起收：先在新玄武的网页里断开" ;;
  *) sed -n '2,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
