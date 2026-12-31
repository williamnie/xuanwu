#!/usr/bin/env bash
# R49 人工验收入口。只读本地提交，在四个独立副本里运行对应夹具。只允许 Git 的本地文件协议。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
export GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0
original=93f4c6e6b21709e024ebbcd0af242382b31ba91e
questions=69d8c084a10b137442ed9ccd72deff74fe6d820b
patch=485a3d74abbfc5d29ed0fc920ed25dc9a06996ea
candidate=$(git rev-parse HEAD)
test "$(git rev-parse "$questions^")" = "$original"
test "$(git diff --name-only "$original" "$questions")" = backend-ts/src/core/communication/replies/planReplyBoundaries.test.ts
test -d backend-ts/node_modules
tmp=$(mktemp -d "${TMPDIR:-/tmp}/revision-replay.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT

run_suite() (
  cd "$1/backend-ts"
  env -i PATH="$PATH" HOME="$1/home" TMPDIR="$1/tmp" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=file BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    bun --no-env-file test --timeout 30000 "$2"
)

replay() {
  local rev=$1 expected=$2 failures=$3 tree="$tmp/$1" status=0
  # 各版依赖不夹带工作区中的源码。锁文件不同就需要独立准备对应版本的依赖。
  git diff --quiet "$rev" "$candidate" -- backend-ts/package.json backend-ts/bun.lock backend-ts/bun.lockb
  mkdir -p "$tree/home" "$tree/tmp"
  git archive "$rev" backend-ts scripts | tar -x -C "$tree"
  if [[ $(uname -s) = Darwin ]]; then
    cp -cR backend-ts/node_modules "$tree/backend-ts/"
  else
    cp -R backend-ts/node_modules "$tree/backend-ts/"
  fi
  run_suite "$tree" ./src/core/communication/replies >"$tree/reply.log" 2>&1 || status=$?
  echo "$rev exit=$status"
  grep -E '^[[:space:]]*[0-9]+ (pass|fail)$|^Ran [0-9]+' "$tree/reply.log"
  grep -Eq "^[[:space:]]*$expected pass$" "$tree/reply.log"
  grep -Eq "^[[:space:]]*$failures fail$" "$tree/reply.log"
  if [[ "$rev" = "$questions" ]]; then
    test "$status" = 1
    grep -q 'planReplyBoundaries.test.ts:405:' "$tree/reply.log"
    grep -q 'planReplyBoundaries.test.ts:480:' "$tree/reply.log"
    grep -Eq '^\+.*"status": "skip"' "$tree/reply.log"
    grep -Eq '^\+.*"status": "draft"' "$tree/reply.log"
  else
    test "$status" = 0
  fi
}

replay "$original" 45 0
replay "$questions" 45 2
replay "$patch" 47 0
replay "$candidate" 47 0
run_suite "$tmp/$candidate" ./src/core/exam/revisionReplay.test.ts
