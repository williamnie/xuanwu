#!/bin/bash
# launchd 每 15 秒执行一次，同一任务不会并发。健康检查独立于受监控的 Bun 进程。
set -euo pipefail
umask 077
label="gui/$(id -u)/xuanwu-core"
logs="$HOME/.xuanwu/logs"
state="$logs/xuanwu-core-health.state"
log="$logs/xuanwu-core-health.log"

# 只管源码安装的本机中枢。停止、正在替换或切换到发布包时，不唤醒服务。
hub_pid() {
  launchctl print "$label" 2>/dev/null | awk '
    $1 == "state" && $3 == "running" { running = 1 }
    $1 == "pid" && $3 ~ /^[1-9][0-9]*$/ { pid = $3 }
    { sub(/^[[:space:]]*/, "") }
    $0 == "path = " ENVIRON["HOME"] "/Library/LaunchAgents/xuanwu-core.plist" { installed = 1 }
    $0 == "working directory = " ENVIRON["HOME"] "/.xuanwu/core-app/backend-ts" { source = 1 }
    END { if (running && installed && source && pid) print pid; else exit 1 }
  '
}
pid="$(hub_pid)" || exit 0
mkdir -p "$logs"
prior=0 misses=0 last=0 second=0 third=0
if [[ -f "$state" ]]; then
  read -r prior misses last second third < "$state" || exit 1
  for field in "$prior" "$misses" "$last" "$second" "$third"; do
    [[ "$field" =~ ^(0|[1-9][0-9]{0,11})$ ]] || exit 1
  done
fi
save() {
  local temp
  temp="$(mktemp "$state.XXXXXX")"
  printf '%s %s %s %s %s\n' "$pid" "$misses" "$last" "$second" "$third" > "$temp"
  mv -f "$temp" "$state"
}
if body="$(curl -q -fsS --noproxy '*' --max-time 3 --max-filesize 1024 http://127.0.0.1:3570/api/alive 2>/dev/null)" &&
    [[ "$body" == '{"ok":true}' ]]; then
  if (( misses )); then misses=0; save; fi
  exit 0
fi
if [[ "$prior" != "$pid" ]]; then misses=0; fi
if (( misses < 4 )); then misses=$((misses + 1)); save; fi
if (( misses < 4 )); then exit 0; fi

# 五分钟一次、一小时最多三次。新 PID 和一次成功只清连续失败数，不重置额度。
now="$(date +%s)"
if (( now - last < 300 || now - third < 3600 )); then exit 0; fi
rev="$(cat "$HOME/.xuanwu/core-app/COMMIT" 2>/dev/null || true)"
[[ "$rev" =~ ^[0-9a-f]{7,64}$ ]] || rev=unknown
# 不收集命令行、环境、响应正文或中枢日志。
stats="$(ps -p "$pid" -o %cpu=,rss=,etime=,state= 2>/dev/null)" || exit 0
[[ "$(hub_pid)" == "$pid" ]] || exit 0
printf '%s pid=%s commit=%s misses=%s cpu/rss/elapsed/state=%s\n' "$(date -u +%FT%TZ)" "$pid" "$rev" "$misses" "$stats" >> "$log"
third="$second"; second="$last"; last="$now"; misses=0
save
# 只终止仍挂在这一标签下的故障实例，由 KeepAlive 接管。绝不主动启动或恢复已停服务。
[[ "$(hub_pid)" == "$pid" ]] || exit 0
launchctl kill SIGKILL "$label"
