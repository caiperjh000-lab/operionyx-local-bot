#!/usr/bin/env bash
# 리눅스(와 macOS)에서 디스코드 봇을 켜고 끄는 도구. 봇 폴더의 manage.sh로 부릅니다.
#
#   ./manage.sh             메뉴
#   ./manage.sh setup       설치·설정 도우미: 필요한 프로그램 확인 → 패키지 설치 → 설정 → Claude 로그인 → 켜기
#   ./manage.sh update      새 버전 받기 (받은 뒤 봇을 다시 켭니다)
#   ./manage.sh install     컴퓨터를 켜면 자동으로 켜지게 등록하고, 지금 켭니다 (systemd 사용자 서비스)
#   ./manage.sh uninstall   자동 시작 등록을 지웁니다 (켜져 있으면 끕니다)
#   ./manage.sh start       터미널을 닫아도 계속 돌도록 뒤에서 켭니다
#   ./manage.sh stop        끕니다 (봇이 실행 중인 Claude 작업도 함께 멈춥니다)
#   ./manage.sh restart     껐다 켭니다. .env를 바꾼 뒤에 씁니다
#   ./manage.sh status      켜져 있는지, 자동 시작이 등록돼 있는지 보여줍니다
#   ./manage.sh log         최근 로그를 보여줍니다
#   ./manage.sh test        기능 시험 (설정 점검, 가짜 Claude 흐름 시험, 실제 Claude 시험)
#   ./manage.sh backup      백업 만들기 (설정(.env)·상태·기억·작업 폴더 → backups/ 또는 BACKUP_DIR)
#   ./manage.sh backup verify <파일> | list | prune   백업 검사 · 목록 · 보관 정리 (tools/backup.mjs)
#   ./manage.sh restore <파일> [--force] [--start]   백업에서 복원 (봇을 끄고 복원, 켜져 있었다면 다시 켬)
#   ./manage.sh foreground  지금 터미널에서 켭니다 (Ctrl+C로 끔)
#   run                     자동 시작(systemd)이 쓰는 내부 명령입니다. 직접 쓸 일은 없습니다
#
# 관리자 권한(sudo)은 필요 없습니다. 지금 로그인한 사용자 계정으로만 돕니다.
# 이 파일은 인터넷에서 아무것도 받지 않습니다. 받아서 설치하는 일(setup, update)은 linux-setup.sh가 합니다.
# macOS의 기본 bash(3.2)에서도 돌도록 새 문법은 쓰지 않습니다.
set -u

# ── 위치 ─────────────────────────────────────────────
SELF="${BASH_SOURCE[0]}"
while [ -L "$SELF" ]; do # 링크로 불렀어도 실제 파일이 있는 곳을 찾는다
  link_dir=$(cd -P "$(dirname "$SELF")" && pwd)
  SELF=$(readlink "$SELF")
  case "$SELF" in /*) ;; *) SELF="$link_dir/$SELF" ;; esac
done
SCRIPT_DIR=$(cd -P "$(dirname "$SELF")" && pwd)
SELF="$SCRIPT_DIR/$(basename "$SELF")"
BOT_DIR=$(dirname "$SCRIPT_DIR")
BOT_JS="$BOT_DIR/bot.js"
LOG_DIR="$BOT_DIR/logs"
OUT_LOG="$LOG_DIR/bot.log"
ERR_LOG="$LOG_DIR/bot.err.log"
UNIT="claude-discord-bot.service"
UNIT_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT"
NODE=""

# ── 화면 ─────────────────────────────────────────────
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != "dumb" ]; then
  C_OK=$'\033[32m' C_WARN=$'\033[33m' C_ERR=$'\033[31m' C_DIM=$'\033[2m' C_BOLD=$'\033[1m' C_OFF=$'\033[0m'
else
  C_OK="" C_WARN="" C_ERR="" C_DIM="" C_BOLD="" C_OFF=""
fi
say() { printf '%s\n' "$*"; }
ok() { printf '%s%s%s\n' "$C_OK" "$*" "$C_OFF"; }
warn() { printf '%s%s%s\n' "$C_WARN" "$*" "$C_OFF"; }
err() { printf '%s%s%s\n' "$C_ERR" "$*" "$C_OFF"; }
dim() { printf '%s%s%s\n' "$C_DIM" "$*" "$C_OFF"; }
title() { printf '\n%s%s%s\n' "$C_BOLD" "$*" "$C_OFF"; }

# ── 찾기 ─────────────────────────────────────────────
# 이 봇을 돌릴 수 있는 버전의 Node.js인지 (기준은 version.js에 있다)
node_ok() {
  "$1" -e 'import(require("url").pathToFileURL(process.argv[1]).href).then((v) => process.exit(v.nodeProblem() ? 1 : 0), () => process.exit(1))' "$BOT_DIR/version.js" >/dev/null 2>&1
}

# Node.js를 찾는다. 자동 시작(systemd, cron)은 내 터미널과 PATH가 달라서, 찾은 위치를 그대로 적어 둔다.
# 여러 개가 깔려 있으면 봇을 돌릴 수 있는 버전을 고른다 (apt로 깐 오래된 것과 nvm으로 깐 새것이 함께 있는 경우).
find_node() {
  local n first=""
  for n in "$(command -v node 2>/dev/null)" "$HOME/.local/bin/node" /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node "$HOME/.volta/bin/node" \
    "$(printf '%s\n' "${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node | sort -V 2>/dev/null | tail -n 1)"; do # 마지막: nvm으로 설치한 것 중 가장 높은 버전
    if [ -z "$n" ] || [ ! -x "$n" ]; then continue; fi
    if [ -z "$first" ]; then first=$n; fi
    if node_ok "$n"; then
      printf '%s\n' "$n"
      return 0
    fi
  done
  # 새 버전이 하나도 없으면 찾은 것을 그대로 돌려준다 (버전이 낮다는 안내는 ready가 한다)
  if [ -n "$first" ]; then
    printf '%s\n' "$first"
    return 0
  fi
  return 1
}

# 켤 준비가 됐는지: Node.js, 설정 파일, 패키지
ready() {
  if ! NODE=$(find_node); then
    err 'Node.js(node)를 찾을 수 없습니다. ./manage.sh setup 을 하면 설치를 도와줍니다 (직접 설치: https://nodejs.org).'
    return 1
  fi
  # 버전이 너무 낮으면 여기서 이유를 알려준다 (우분투·데비안의 apt 기본 버전은 18)
  local msg
  if ! msg=$("$NODE" -e 'import(require("url").pathToFileURL(process.argv[1]).href).then((v) => v.requireNode())' "$BOT_DIR/version.js" 2>&1); then
    say "$msg"
    dim "(찾은 Node.js: $NODE)"
    return 1
  fi
  if [ "$(id -u)" = 0 ]; then
    warn '⚠ 관리자(root) 계정입니다. 봇이 시키는 작업도 관리자 권한으로 실행되므로, 일반 사용자 계정으로 돌리는 것을 권합니다.'
  fi
  if [ ! -f "$BOT_DIR/.env" ]; then
    warn '.env가 없습니다. 먼저 ./manage.sh setup 으로 설치·설정을 하세요 (설정만 하려면 봇 폴더에서 npm run setup).'
    return 1
  fi
  if [ ! -d "$BOT_DIR/node_modules/discord.js" ]; then
    warn '패키지가 설치돼 있지 않습니다. ./manage.sh setup 을 하거나, 봇 폴더에서 npm install 을 하세요.'
    return 1
  fi
  return 0
}

# 프로세스의 명령줄과 이름. 리눅스에서는 /proc에서 바로 읽는다:
# ps는 화면 폭(COLUMNS)에 맞춰 명령줄을 자를 수 있고, BusyBox(Alpine 등)의 ps에는 -p 가 없다.
# 잘리거나 못 읽으면 켜진 봇을 못 찾아서, 봇을 하나 더 켜거나 끄지 못하게 된다.
proc_args() {
  if [ -r "/proc/$1/cmdline" ]; then
    { tr '\0' ' ' <"/proc/$1/cmdline"; } 2>/dev/null | sed 's/ $//'
  else
    ps -ww -p "$1" -o args= 2>/dev/null
  fi
}
proc_comm() {
  if [ -r "/proc/$1/comm" ]; then
    cat "/proc/$1/comm" 2>/dev/null
  else
    ps -p "$1" -o comm= 2>/dev/null
  fi
}

# 이 폴더의 봇(node bot.js)이 돌고 있는 프로세스 번호들.
# 이 도구로 켠 것(절대 경로)과, 봇 폴더에서 npm start나 node bot.js로 켠 것을 모두 찾는다.
bot_pids() {
  local pid args comm first cwd
  for pid in $(pgrep -f '(^|[ /])bot(\.js)?( |$)' 2>/dev/null); do
    args=$(proc_args "$pid")
    if [ -z "$args" ]; then continue; fi # 그 사이에 끝난 프로세스
    # node로 돌고 있는 것만 (npm이 띄운 'sh -c node bot.js' 같은 껍데기는 뺀다)
    comm=$(proc_comm "$pid")
    first=${args%% *}
    case "${comm##*/}:${first##*/}" in node:* | nodejs:* | MainThread:* | *:node | *:nodejs) ;; *) continue ;; esac
    case "$args" in
    *"$BOT_JS"*)
      printf '%s\n' "$pid"
      continue
      ;;
    esac
    case "$args" in
    *" bot.js" | *" ./bot.js" | *" bot" | *" ./bot")
      cwd=$(readlink "/proc/$pid/cwd" 2>/dev/null || lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
      [ "$cwd" = "$BOT_DIR" ] && printf '%s\n' "$pid"
      ;;
    esac
  done
}
is_running() { [ -n "$(bot_pids)" ]; }

# systemd 사용자 서비스를 쓸 수 있는지 (도커·WSL1·macOS 등에서는 못 씀)
have_systemd() {
  command -v systemctl >/dev/null 2>&1 || return 1
  systemctl --user show-environment >/dev/null 2>&1
}
# 등록된 자동 시작이 어느 폴더의 봇인지 (등록이 없으면 빈 글)
unit_bot_dir() {
  [ -f "$UNIT_FILE" ] || return 0
  sed -n 's/^# 봇 폴더: //p' "$UNIT_FILE" | head -n 1
}
is_installed() { [ -f "$UNIT_FILE" ] && [ "$(unit_bot_dir)" = "$BOT_DIR" ]; }
sc() { systemctl --user "$@"; }

# ── 보여주기 ─────────────────────────────────────────
show_state() {
  local pids pid n=0
  pids=$(bot_pids)
  if [ -z "$pids" ]; then
    warn '봇: 꺼져 있음'
  else
    for pid in $pids; do
      n=$((n + 1))
      ok "봇: 켜져 있음 (PID $pid, $(ps -p "$pid" -o lstart= 2>/dev/null | sed 's/^ *//')부터)"
    done
    if [ "$n" -gt 1 ]; then
      err '⚠ 봇이 두 개 이상 켜져 있습니다. 같은 메시지에 두 번 답할 수 있으니 끈 뒤 다시 켜세요.'
    fi
  fi
  if is_installed; then
    if have_systemd && sc is-enabled --quiet "$UNIT" 2>/dev/null; then
      say '자동 시작: 등록됨 (컴퓨터를 켜면 뒤에서 켜짐)'
    else
      say '자동 시작: 등록 파일은 있지만 꺼져 있음 ("자동 시작 등록"을 다시 하세요)'
    fi
  elif [ -f "$UNIT_FILE" ]; then
    say "자동 시작: 다른 폴더의 봇이 등록돼 있음 ($(unit_bot_dir))"
  else
    say '자동 시작: 등록 안 됨'
  fi
}

show_log() {
  local lines=${1:-30} f
  for f in "$OUT_LOG" "$ERR_LOG"; do
    say ''
    dim "── $(basename "$f") (마지막 ${lines}줄) ──"
    if [ -f "$f" ]; then
      tail -n "$lines" "$f"
    else
      say '(아직 없음)'
    fi
  done
}

# ── 켜고 끄기 ────────────────────────────────────────
# 봇을 켜서 끝날 때까지 이 자리에서 돌린다 (systemd와 "뒤에서 켜기"가 부름). 로그는 logs 폴더에 남긴다.
run_bot() {
  if is_running; then return 0; fi # 이미 켜져 있으면 하나 더 켜지 않음
  NODE=$(find_node) || {
    err 'Node.js(node)를 찾을 수 없습니다.'
    return 1
  }
  mkdir -p "$LOG_DIR"
  local f
  for f in "$OUT_LOG" "$ERR_LOG"; do
    [ -f "$f" ] && mv -f "$f" "${f%.log}.prev.log"
  done
  cd "$BOT_DIR" || return 1
  # exec: 이 셸이 그대로 node가 된다. 그래서 끄는 신호가 봇에 바로 전달된다.
  exec "$NODE" "$BOT_JS" >>"$OUT_LOG" 2>>"$ERR_LOG" </dev/null
}

wait_login() {
  # 디스코드에 접속하는 데 몇 초 걸린다.
  # 로그는 봇이 뜬 뒤에만 본다: 뜨기 전에는 앞에 켰을 때의 로그("로그인: ...")가 그대로 남아 있어서,
  # 그것을 보고 기다리기를 그만두면 느린 컴퓨터에서는 봇이 뜨기도 전에 "켜지지 않았습니다"라고 하게 된다.
  local i=0 seen=0
  while [ "$i" -lt 20 ]; do
    sleep 1
    i=$((i + 1))
    if is_running; then
      seen=1
      if grep -q '로그인:' "$OUT_LOG" 2>/dev/null; then break; fi
    elif [ "$seen" = 1 ] || [ "$i" -ge 10 ]; then
      # 떴다가 바로 꺼졌거나, 10초가 지나도 뜨지 않았다
      break
    fi
  done
}

start_bot() {
  if is_running; then
    say '봇이 이미 켜져 있습니다.'
    show_state
    return 0
  fi
  ready || return 1
  if is_installed && have_systemd; then
    sc start "$UNIT" || {
      err '켜지 못했습니다. 아래 로그를 확인하세요.'
      show_log 10
      return 1
    }
  elif command -v setsid >/dev/null 2>&1; then
    # 새 세션으로 띄워 터미널을 닫아도 계속 돌게 한다
    setsid "$BASH" "$SELF" run </dev/null >/dev/null 2>&1 &
  else
    nohup "$BASH" "$SELF" run </dev/null >/dev/null 2>&1 &
  fi
  wait_login
  if is_running; then
    if grep -q '로그인:' "$OUT_LOG" 2>/dev/null; then
      ok '봇을 켰습니다. 터미널을 닫아도 계속 돕니다.'
    else
      warn '봇을 켰지만 아직 디스코드에 접속하지 못했습니다. 아래 로그를 확인하세요 (인터넷이 잡히면 저절로 접속합니다).'
    fi
    show_log 10
    return 0
  fi
  err '봇이 켜지지 않았습니다. 아래 로그를 확인하세요.'
  show_log 10
  return 1
}

stop_bot() {
  local pids pid i=0
  pids=$(bot_pids)
  # 자동 시작으로 켠 봇은 systemd에게 끄라고 한다 (다 꺼질 때까지 기다린다)
  if is_installed && have_systemd; then sc stop "$UNIT" 2>/dev/null; fi
  if [ -z "$pids" ]; then
    say '봇이 꺼져 있습니다.'
    return 0
  fi
  # 아직 남아 있으면 정상 종료를 부탁한다: 봇이 하던 Claude 작업을 멈추고 스스로 끝난다 (길어도 10초)
  for pid in $(bot_pids); do kill -TERM "$pid" 2>/dev/null; done
  while [ "$i" -lt 15 ] && is_running; do
    sleep 1
    i=$((i + 1))
  done
  if is_running; then
    for pid in $(bot_pids); do kill -KILL "$pid" 2>/dev/null; done
    sleep 1
  fi
  if is_running; then
    err '봇이 아직 꺼지지 않았습니다. 잠시 뒤 다시 해 보세요.'
    return 1
  fi
  say '봇을 껐습니다.'
}

# ── 자동 시작 ────────────────────────────────────────
# systemd가 특별하게 읽는 글자를 바꿔 적는다
#   unit_escape: % → %%          unit_quote: 따옴표로 감싸고, 안의 \ 와 " 앞에 \ 를 붙임
#   unit_arg:    명령 줄(ExecStart)에서는 $ 도 $$ 로
unit_escape() { printf '%s' "$1" | sed -e 's/%/%%/g'; }
unit_quote() { printf '"%s"' "$(unit_escape "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')"; }
unit_arg() { unit_quote "$1" | sed -e 's/\$/$$/g'; }

install_autostart() {
  ready || return 1
  if ! have_systemd; then
    warn '이 컴퓨터에서는 systemd 사용자 서비스를 쓸 수 없어 자동 시작을 등록하지 못했습니다.'
    say '(도커·WSL1·macOS이거나, ssh가 아닌 방식으로 들어온 경우입니다.)'
    say "대신 cron을 쓸 수 있습니다. 'crontab -e'로 아래 한 줄을 넣으세요:"
    say "  @reboot bash '$SELF' start >/dev/null 2>&1"
    return 1
  fi
  local other
  other=$(unit_bot_dir)
  if [ -f "$UNIT_FILE" ] && [ "$other" != "$BOT_DIR" ]; then
    # 자동 시작은 한 폴더만 등록된다. 전에 등록한 폴더의 봇은 끄고 이 폴더로 바꾼다.
    sc stop "$UNIT" 2>/dev/null
    warn "전에 등록돼 있던 폴더(${other:-알 수 없음}) 대신 이 폴더의 봇을 등록합니다."
  fi
  mkdir -p "$(dirname "$UNIT_FILE")" "$LOG_DIR"
  # 내 터미널의 PATH를 적어 둔다: 자동 시작은 PATH가 짧아서 claude, git, nvm의 node를 못 찾는다
  local node_dir path_now
  node_dir=$(dirname "$NODE")
  path_now="$node_dir:$HOME/.local/bin:${PATH:-/usr/local/bin:/usr/bin:/bin}"
  cat >"$UNIT_FILE" <<EOF
# Claude 디스코드 봇 자동 시작 (manage.sh가 만든 파일입니다. 지우려면: ./manage.sh uninstall)
# 봇 폴더: $BOT_DIR
[Unit]
Description=Claude Discord Bot

[Service]
Type=simple
WorkingDirectory=$(unit_escape "$BOT_DIR")
ExecStart=/usr/bin/env bash $(unit_arg "$SELF") run
Environment=$(unit_quote "PATH=$path_now")
# 오류로 끝나면 30초 뒤 다시 켠다. 직접 끄면(stop) 다시 켜지 않는다.
Restart=on-failure
RestartSec=30
# 끌 때: 봇과 봇이 띄운 Claude 작업에 종료를 부탁하고, 20초 안에 안 끝나면 강제로 끝낸다
TimeoutStopSec=20

[Install]
WantedBy=default.target
EOF
  sc daemon-reload
  if ! sc enable "$UNIT" >/dev/null 2>&1; then
    err '자동 시작을 등록하지 못했습니다 (systemctl --user enable 실패).'
    return 1
  fi
  ok '자동 시작을 등록했습니다.'
  # 로그인하지 않아도(재부팅 직후, ssh를 끊은 뒤에도) 돌게 하려면 linger가 필요하다
  if command -v loginctl >/dev/null 2>&1; then
    if [ "$(loginctl show-user "$(id -un)" -p Linger 2>/dev/null)" = "Linger=yes" ] ||
      loginctl --no-ask-password enable-linger "$(id -un)" >/dev/null 2>&1; then
      say '컴퓨터를 켜면 로그인하지 않아도 봇이 켜집니다.'
    else
      warn '지금은 로그인해 있는 동안에만 봇이 돕니다 (로그아웃하면 꺼짐).'
      say "로그인하지 않아도 돌게 하려면 한 번만 실행하세요:  sudo loginctl enable-linger $(id -un)"
    fi
  fi
  if is_running; then
    say ''
    warn '지금 다른 방법으로 켠 봇이 있어서 새로 켜지는 않았습니다.'
    say '"끄기"를 한 뒤 "켜기"를 고르면 그때부터 자동 시작으로 돕니다.'
    return 0
  fi
  start_bot
}

uninstall_autostart() {
  if ! is_installed; then
    say '자동 시작이 등록돼 있지 않습니다.'
    return 0
  fi
  stop_bot
  if have_systemd; then
    sc disable "$UNIT" >/dev/null 2>&1
  fi
  rm -f "$UNIT_FILE"
  if have_systemd; then sc daemon-reload; fi
  say '자동 시작 등록을 지웠습니다. 앞으로는 ./manage.sh start 로 켜세요.'
}

foreground() {
  if is_running; then
    warn '봇이 이미 켜져 있습니다 (자동 시작 또는 다른 터미널).'
    say '두 개를 켜면 같은 메시지에 두 번 답하므로, 여기서는 켜지 않습니다.'
    say '끄려면 ./manage.sh stop 을 하세요.'
    return 1
  fi
  ready || return 1
  cd "$BOT_DIR" || return 1
  exec "$NODE" "$BOT_JS"
}

self_test() {
  local c m yes
  title '기능 시험'
  say '  1. 설정 점검 (무료, 몇 초): .env, 디스코드 토큰과 권한, Claude 로그인, 작업 폴더'
  say '  2. 흐름 시험 (무료, 1분 안쪽): 가짜 Claude로 오너, 리뷰어, 중재자의 모든 경우'
  say '  3. 실제 Claude 시험 (사용량 듦, 몇 분): 임시 폴더에서 오너, !검토, 중재자, 테스트 실행'
  say '  4. 전부'
  say '  0. 돌아가기'
  read -r -p '번호: ' c || return 0
  case "$(printf '%s' "$c" | tr -d '[:space:]')" in
  1) m=check ;;
  2) m=flow ;;
  3) m=real ;;
  4) m=all ;;
  *) return 0 ;;
  esac
  if [ "$m" = real ] || [ "$m" = all ]; then
    read -r -p '실제 Claude 시험은 Claude 사용량이 듭니다 (실행 5~8회). 계속할까요? [y/N] ' yes || return 0
    case "$yes" in [yY]*) ;; *) return 0 ;; esac
  fi
  NODE=$(find_node) || {
    err 'Node.js(node)를 찾을 수 없습니다.'
    return 1
  }
  (cd "$BOT_DIR" && "$NODE" tools/selftest.mjs "$m")
}

# ── 백업과 복원 ──────────────────────────────────────
# 백업 도구(tools/backup.mjs)는 Node.js로 돌며 .env 내용은 화면에 찍지 않는다.
backup_tool() {
  NODE=$(find_node) || {
    err 'Node.js(node)를 찾을 수 없습니다.'
    return 1
  }
  if [ ! -f "$BOT_DIR/tools/backup.mjs" ]; then
    err '백업 도구(tools/backup.mjs)가 없습니다. ./manage.sh update 로 새 버전을 받으세요.'
    return 1
  fi
  (cd "$BOT_DIR" && "$NODE" tools/backup.mjs "$@")
}

backup_main() {
  if [ "$#" = 0 ]; then
    backup_tool create
    return $?
  fi
  case "$1" in
  create | verify | list | prune) backup_tool "$@" ;;
  -h | --help | help) backup_tool --help ;;
  *) backup_tool create "$@" ;;
  esac
}

restore_menu() {
  local archive
  read -r -p '백업 파일 경로: ' archive || return 0
  archive=$(printf '%s' "$archive" | sed 's/^ *//; s/ *$//')
  if [ -z "$archive" ]; then return 0; fi
  restore_main "$archive"
}

# 복원: 봇이 켜져 있으면 먼저 끄고 복원한다. 켜져 있었다면(또는 --start) 복원 뒤 다시 켠다.
restore_main() {
  if [ "$#" = 0 ]; then
    err '쓰는 법: ./manage.sh restore <백업.tar.gz> [--force] [--working-dir 경로] [--memory-dir 경로] [--state-dir 경로] [--start]'
    return 2
  fi
  local start=0 was_running=0 a
  for a in "$@"; do
    if [ "$a" = "--start" ]; then start=1; fi
  done
  if ! command -v pgrep >/dev/null 2>&1 || ! command -v ps >/dev/null 2>&1; then
    err '봇을 끄고 켜려면 ps와 pgrep이 필요합니다. procps 패키지를 설치하거나, 봇을 직접 끈 뒤 node tools/backup.mjs restore 로 복원하세요.'
    return 1
  fi
  if is_running; then
    was_running=1
    say '복원하기 전에 봇을 끕니다.'
    stop_bot || return 1
  fi
  if ! backup_tool restore "$@"; then
    if [ "$was_running" = 1 ]; then
      warn '복원하지 못했습니다. 꺼 두었던 봇을 다시 켭니다.'
      start_bot
    fi
    return 1
  fi
  if [ "$was_running" = 1 ] || [ "$start" = 1 ]; then
    if [ "${CLAUDE_BOT_NO_START:-}" = 1 ]; then
      say 'CLAUDE_BOT_NO_START=1 이라 봇을 다시 켜지 않습니다 (./manage.sh start 로 켜세요).'
      return 0
    fi
    start_bot || return 1
  else
    say '봇은 꺼져 있습니다. ./manage.sh start 로 켜세요 (자동 시작을 쓰면 ./manage.sh install).'
  fi
}

# 설치·설정 도우미와 업데이트는 linux-setup.sh가 한다 (그 파일만 인터넷에서 받아 설치한다)
helper() { bash "$SCRIPT_DIR/linux-setup.sh" "$@"; }

menu() {
  local c
  while :; do
    title '==== Claude 디스코드 봇 관리 ===='
    show_state
    if [ ! -f "$BOT_DIR/.env" ] || [ ! -d "$BOT_DIR/node_modules/discord.js" ]; then
      warn '아직 설치가 끝나지 않았습니다. 8번(설치·설정 도우미)부터 하세요.'
    fi
    say ''
    say '  1. 켜기'
    say '  2. 끄기'
    say '  3. 다시 켜기 (.env를 바꾼 뒤)'
    say '  4. 로그 보기'
    say '  5. 컴퓨터를 켜면 자동 시작 등록'
    say '  6. 자동 시작 해제'
    say '  7. 기능 시험 (중재자 포함)'
    say '  8. 설치·설정 도우미 (처음 설치, 설정 바꾸기)'
    say '  9. 업데이트 (새 버전 받기)'
    say '  b. 백업 만들기 (설정·기억·작업 폴더)'
    say '  r. 백업에서 복원 (봇을 끄고 복원)'
    say '  0. 나가기'
    read -r -p '번호: ' c || return 0 # 입력이 끝났으면(터미널이 닫히는 중 등) 나감
    case "$(printf '%s' "$c" | tr -d '[:space:]')" in
    1) start_bot ;;
    2) stop_bot ;;
    3) stop_bot && start_bot ;;
    4) show_log 30 ;;
    5) install_autostart ;;
    6) uninstall_autostart ;;
    7) self_test ;;
    8) helper setup ;;
    9) helper update ;;
    b | B) backup_main create ;;
    r | R) restore_menu ;;
    0) return 0 ;;
    *) say '0~9 중에서 골라 주세요.' ;;
    esac
  done
}

# 설치 도우미(linux-setup.sh)가 위의 함수들을 가져다 쓸 때는 여기서 멈춘다
if [ "${BOT_LIB_ONLY:-}" = 1 ]; then
  # 가져다 쓰는 쪽(source)에서는 return으로 멈추고, 직접 실행했을 때는 return이 안 되므로 exit로 끝낸다
  # shellcheck disable=SC2317
  return 0 2>/dev/null || exit 0
fi

case "${1:-menu}" in
setup | update)
  helper "$1"
  exit $?
  ;;
backup)
  shift
  backup_main "$@"
  exit $?
  ;;
restore)
  shift
  restore_main "$@"
  exit $?
  ;;
esac

if ! command -v pgrep >/dev/null 2>&1 || ! command -v ps >/dev/null 2>&1; then
  err '이 도구는 ps와 pgrep이 필요합니다. procps 패키지를 설치하세요 (예: sudo apt install procps).'
  exit 1
fi

case "${1:-menu}" in
menu) menu ;;
install) install_autostart ;;
uninstall) uninstall_autostart ;;
start) start_bot ;;
stop) stop_bot ;;
restart) stop_bot && start_bot ;;
status)
  show_state
  show_log 10
  ;;
log) show_log 50 ;;
test) self_test ;;
foreground) foreground ;;
run) run_bot ;;
*)
  say '쓰는 법: ./manage.sh [setup | update | install | uninstall | start | stop | restart | status | log | test | backup | restore | foreground]'
  say '아무것도 적지 않으면 메뉴가 나옵니다.'
  exit 2
  ;;
esac
