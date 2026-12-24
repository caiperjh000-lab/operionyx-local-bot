#!/usr/bin/env bash
# 설치·설정 도우미 (리눅스·macOS). 봇 폴더의 manage.sh로 부릅니다.
#
#   ./manage.sh setup    처음 설치와 설정: Node.js·Claude Code 확인(없으면 설치) → 패키지 설치 → 설정 → Claude 로그인 → 켜기
#                        AGENT_BACKEND=local이면 Claude Code 설치·로그인을 건너뛰고 로컬 모델 서버만 확인합니다
#                        설치한 뒤에 다시 실행하면 빠진 것만 채우고, 설정을 바꿀지 물어봅니다
#   ./manage.sh update   새 버전 받기: git pull → 패키지 설치 → 켜져 있던 봇을 다시 켜기
#
# 인터넷에서 프로그램을 받아 설치하는 일은 이 파일만 합니다.
#   · Node.js: nvm(https://github.com/nvm-sh/nvm)으로 내 계정에만 설치 (Node.js 자체는 nvm이 https://nodejs.org 에서 받습니다)
#   · Claude Code: 공식 설치 프로그램(https://claude.ai/install.sh)으로 내 계정에만 설치
# 프로그램은 받기 전에 무엇을 받는지 알려주고 물어봅니다.
# 봇에 필요한 패키지(npm install)와 봇의 새 버전(git pull)은 이 도우미가 하려는 일 그 자체라서 묻지 않고 받습니다.
# 관리자 권한(sudo)은 한 곳에서만 씁니다: 받아 온 Node.js가 켜지는 데 필요한 라이브러리(libatomic)가
# 이 컴퓨터에 없을 때, 실행할 명령을 보여주고 물어본 뒤 배포판의 패키지로 설치합니다 (repair_node).
#
# 환경변수로 바꿀 수 있는 것
#   CLAUDE_BOT_YES=1        묻지 않고 기본 답으로 진행 (물어볼 수 없는 자동 실행용)
#   CLAUDE_BOT_NO_START=1   봇을 켜거나 자동 시작을 등록하지 않음 (설치만 확인할 때)
# macOS의 기본 bash(3.2)에서도 돌도록 새 문법은 쓰지 않습니다.
set -u

NVM_VERSION="v0.41.0"  # Node.js를 설치할 때 받는 nvm의 버전
CLAUDE_MIN="2.1.259"   # 이 봇이 필요로 하는 Claude Code의 가장 낮은 버전
INSTALL_ONE_LINER='curl -fsSL https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | bash'

# 관리 스크립트의 함수(say, find_node, start_bot, install_autostart 등)를 가져다 쓴다
BOT_LIB_ONLY=1
# shellcheck source-path=SCRIPTDIR
# shellcheck source=linux-bot.sh
. "$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)/linux-bot.sh"

CLAUDE=""
TOLD_NONE=""
# 물어볼 수 있는지: ask(터미널에서 직접 실행) · yes(묻지 않고 기본 답으로) · none(물어볼 수 없음)
case "${CLAUDE_BOT_YES:-}" in
1) ASK=yes ;;
*) if [ -t 0 ]; then ASK=ask; else ASK=none; fi ;;
esac

# ── 묻기와 받기 ──────────────────────────────────────
step() { printf '\n%s[%s/%s] %s%s\n' "$C_BOLD" "$1" "$2" "$3" "$C_OFF"; }
have() { command -v "$1" >/dev/null 2>&1; }
# git은 실제로 돌려 본다: macOS에는 개발자 도구를 설치하기 전에도 git이라는 이름의 껍데기가 있다
have_git() { git --version >/dev/null 2>&1; }

# 예/아니오를 묻는다:  confirm "질문" Y|N   (Y|N은 엔터만 쳤을 때의 답. 예라고 하면 0을 돌려준다)
confirm() {
  local q=$1 def=${2:-Y} hint a
  if [ "$def" = Y ]; then hint='[Y/n]'; else hint='[y/N]'; fi
  case "$ASK" in
  yes)
    if [ "$def" = Y ]; then
      say "$q → 예 (묻지 않고 진행)"
      return 0
    fi
    say "$q → 아니오 (묻지 않고 진행)"
    return 1
    ;;
  none)
    # 물어볼 수 없으면 묻는 일은 하지 않는다 (모든 물음에 "아니오": 프로그램을 설치하거나, 설정을 바꾸거나, 봇을 켜지 않는다)
    say "$q → 건너뜀 (물어볼 수 없는 환경)"
    if [ -z "$TOLD_NONE" ]; then
      TOLD_NONE=1
      warn '터미널에서 직접 실행한 것이 아니라서 물어볼 수 없습니다. 묻지 않고 기본 답으로 진행하려면 CLAUDE_BOT_YES=1 을 앞에 붙여 다시 실행하세요.'
    fi
    return 1
    ;;
  esac
  while :; do
    read -r -p "$q $hint " a || return 1
    case "$a" in
    '')
      if [ "$def" = Y ]; then return 0; fi
      return 1
      ;;
    [yY] | [yY][eE][sS] | ㅛ | 예 | 네 | 응) return 0 ;;
    [nN] | [nN][oO] | ㅜ | 아니오 | 아니요 | 아니) return 1 ;;
    esac
    say 'y 또는 n으로 답해 주세요.'
  done
}

# 주소의 내용을 받아 그대로 내보낸다 (curl이 없으면 wget으로)
download() {
  if have curl; then curl -fsSL "$1"; else wget -qO- "$1"; fi
}
need_downloader() {
  if have curl || have wget; then return 0; fi
  err '파일을 받으려면 curl이나 wget이 필요합니다. 먼저 설치하세요 (예: sudo apt install curl).'
  return 1
}

# 버전 비교: version_ge 2.1.300 2.1.259 → 앞의 것이 뒤의 것 이상이면 참
version_ge() {
  [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V 2>/dev/null | head -n 1)" = "$2" ]
}

# ── 1. Node.js ───────────────────────────────────────
node_runs() { "$1" --version >/dev/null 2>&1; }

# 있지만 켜지지 않는 Node.js를 고친다:  repair_node 경로
# 서버·컨테이너처럼 최소로 설치한 리눅스에는, 받아 온 Node.js가 쓰는 라이브러리(libatomic)가 없어서 켜지지 않을 수 있다.
# 그때는 배포판의 패키지로 그 라이브러리를 설치한다. 관리자 권한(sudo)을 쓰는 곳은 이 파일에서 여기 하나뿐이고,
# 실행할 명령을 보여주고 물어본 뒤에 쓴다.
# 돌려주는 값: 0 = 이제 켜진다 · 1 = 아직 켜지지 않는다 (까닭과 할 일을 알려줬다)
repair_node() {
  local node=$1 out lib cmd="" sudo=""
  out=$("$node" --version 2>&1) && return 0
  lib=$(printf '%s\n' "$out" | sed -n 's/.*error while loading shared libraries: \([^:]*\):.*/\1/p' | head -n 1)
  if [ -z "$lib" ]; then
    err "Node.js가 켜지지 않습니다: $node"
    printf '%s\n' "$out" | head -n 5
    say '위의 오류를 해결한 뒤 다시 실행하면 이어서 합니다.'
    return 1
  fi
  err "Node.js를 켜는 데 필요한 라이브러리($lib)가 이 컴퓨터에 없습니다."
  case "$lib" in
  libatomic.so.*)
    if have apt-get; then
      cmd='apt-get update && apt-get install -y libatomic1'
    elif have dnf; then
      cmd='dnf install -y libatomic'
    elif have yum; then
      cmd='yum install -y libatomic'
    fi
    ;;
  esac
  if [ -z "$cmd" ]; then
    say "  배포판의 패키지 관리자로 $lib 이 든 패키지를 설치한 뒤 다시 실행하면 이어서 합니다."
    return 1
  fi
  if [ "$(id -u)" != 0 ]; then
    if ! have sudo; then
      say "  관리자 계정으로 다음을 실행한 뒤 다시 실행하면 이어서 합니다:  $cmd"
      return 1
    fi
    sudo="sudo "
  fi
  say "  다음 명령으로 설치합니다:  ${sudo}sh -c '$cmd'"
  if [ -n "$sudo" ]; then say '  (관리자 권한이 필요해서 비밀번호를 물을 수 있습니다. 이 라이브러리 설치에만 씁니다.)'; fi
  if ! confirm '빠진 라이브러리를 설치할까요?' Y; then
    say '  위의 명령으로 직접 설치한 뒤 다시 실행하면 이어서 합니다.'
    return 1
  fi
  if [ -n "$sudo" ]; then sudo sh -c "$cmd"; else sh -c "$cmd"; fi
  if node_runs "$node"; then return 0; fi
  err '라이브러리를 설치하지 못했거나, 설치한 뒤에도 Node.js가 켜지지 않습니다. 위의 명령을 직접 실행해 본 뒤 다시 실행하세요.'
  return 1
}

ensure_node() {
  if NODE=$(find_node) && node_ok "$NODE"; then
    ok "✓ Node.js $("$NODE" --version) ($NODE)"
    return 0
  fi
  # 있지만 켜지지 않는 Node.js (전에 받아 둔 것에 필요한 라이브러리가 없는 경우 등): 새로 받아도 같으므로 그것부터 고친다
  if [ -n "${NODE:-}" ] && ! node_runs "$NODE"; then
    repair_node "$NODE" || return 1
    if node_ok "$NODE"; then
      ok "✓ Node.js $("$NODE" --version) ($NODE)"
      return 0
    fi
  fi
  if [ -n "${NODE:-}" ]; then
    warn "설치된 Node.js($("$NODE" --version 2>/dev/null))는 너무 오래돼서 봇을 돌릴 수 없습니다 (20.12 이상 필요)."
  else
    warn 'Node.js가 설치돼 있지 않습니다.'
  fi
  if have apk; then
    # Alpine처럼 musl을 쓰는 배포판에서는 nvm이 받아 오는 실행 파일이 돌지 않는다
    say '이 배포판에서는 직접 설치해 주세요:  apk add nodejs npm   (설치한 뒤 다시 실행하면 이어서 합니다)'
    return 1
  fi
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  say '  nvm(Node.js 설치 도구)으로 내 계정에만 설치할 수 있습니다. 관리자 권한은 쓰지 않습니다.'
  say "  · nvm을 받는 곳: https://github.com/nvm-sh/nvm ($NVM_VERSION) → $NVM_DIR 폴더에 설치"
  say '  · Node.js는 nvm이 https://nodejs.org 에서 받아 같은 폴더에 설치합니다'
  say '  · 새 터미널에서도 node를 쓸 수 있게, 셸 설정 파일(~/.bashrc 등)에 nvm을 불러오는 줄이 더해집니다'
  if ! confirm 'nvm으로 Node.js(LTS 버전)를 설치할까요?' Y; then
    say '직접 설치하려면 https://nodejs.org/ko/download 의 안내를 따르세요. 설치한 뒤 다시 실행하면 이어서 합니다.'
    return 1
  fi
  need_downloader || return 1
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    # nvm의 설치 스크립트는 정해 준 폴더가 없으면 멈추는 경우가 있다 (XDG_CONFIG_HOME을 쓰는 환경). 먼저 만들어 둔다.
    if ! mkdir -p "$NVM_DIR"; then
      err "nvm을 설치할 폴더를 만들 수 없습니다: $NVM_DIR"
      return 1
    fi
    download "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" | bash
  fi
  if [ ! -s "$NVM_DIR/nvm.sh" ]; then
    err 'nvm을 설치하지 못했습니다. 인터넷 연결을 확인하고 다시 해 보세요.'
    return 1
  fi
  # nvm은 정해지지 않은 변수를 쓰는 곳이 있어서, 불러와 쓰는 동안에는 그 검사를 끈다
  set +u
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  nvm install --lts
  local rc=$?
  set -u
  if [ "$rc" != 0 ]; then
    err 'Node.js를 설치하지 못했습니다. 인터넷 연결을 확인하고 다시 해 보세요.'
    return 1
  fi
  hash -r
  if NODE=$(find_node) && node_ok "$NODE"; then
    ok "✓ Node.js $("$NODE" --version) 설치됨 ($NODE)"
    return 0
  fi
  # 받기는 했지만 켜지지 않는 경우 (필요한 라이브러리가 없는 최소 설치 환경)
  if [ -n "${NODE:-}" ] && ! node_runs "$NODE"; then
    repair_node "$NODE" || return 1
    if node_ok "$NODE"; then
      ok "✓ Node.js $("$NODE" --version) 설치됨 ($NODE)"
      return 0
    fi
  fi
  err '설치했지만 Node.js를 찾지 못했습니다. 터미널을 새로 열고 ./manage.sh setup 을 다시 실행해 보세요.'
  return 1
}

# ── 2. Claude Code ───────────────────────────────────
find_claude() {
  local c
  c=$(command -v claude 2>/dev/null)
  if [ -n "$c" ]; then
    printf '%s\n' "$c"
    return 0
  fi
  for c in "$HOME/.local/bin/claude" /usr/local/bin/claude /opt/homebrew/bin/claude; do
    if [ -x "$c" ]; then
      printf '%s\n' "$c"
      return 0
    fi
  done
  return 1
}
claude_version() { "$CLAUDE" --version 2>/dev/null | head -n 1 | sed 's/[^0-9.].*$//'; }

ensure_claude() {
  local v
  if CLAUDE=$(find_claude); then
    v=$(claude_version)
    ok "✓ Claude Code ${v:-(버전 모름)} ($CLAUDE)"
  else
    warn 'Claude Code가 설치돼 있지 않습니다.'
    say '  공식 설치 프로그램(https://claude.ai/install.sh)으로 내 계정에만 설치합니다 (~/.local/bin/claude). 관리자 권한은 쓰지 않습니다.'
    if ! confirm 'Claude Code를 설치할까요?' Y; then
      say '직접 설치하려면 https://code.claude.com/docs/ko/setup 의 안내를 따르세요. 설치한 뒤 다시 실행하면 이어서 합니다.'
      return 1
    fi
    need_downloader || return 1
    download https://claude.ai/install.sh | bash
    if ! CLAUDE=$(find_claude); then
      err 'Claude Code를 설치하지 못했습니다. 잠시 뒤 다시 해 보거나 https://code.claude.com/docs/ko/setup 의 방법으로 설치하세요.'
      return 1
    fi
    v=$(claude_version)
    ok "✓ Claude Code ${v:-(버전 모름)} 설치됨 ($CLAUDE)"
  fi
  if [ -n "$v" ] && ! version_ge "$v" "$CLAUDE_MIN"; then
    warn "⚠ 이 봇은 Claude Code $CLAUDE_MIN 이상이 필요합니다. 다음 명령으로 업데이트하세요:  $CLAUDE update"
  fi
  return 0
}

# ── 3. 패키지 ────────────────────────────────────────
# 패키지를 설치하고 나면 그때의 package.json을 node_modules 안에 적어 둔다.
# 새 버전에서 필요한 패키지가 바뀌었거나 전에 설치가 중간에 실패했으면, 적어 둔 것이 지금의 package.json과 달라서 다시 설치한다.
PKG_STAMP="$BOT_DIR/node_modules/.bot-package.json"
packages_current() {
  [ -d "$BOT_DIR/node_modules/discord.js" ] && [ -f "$PKG_STAMP" ] && [ -f "$BOT_DIR/package.json" ] &&
    [ "$(cat "$BOT_DIR/package.json")" = "$(cat "$PKG_STAMP")" ]
}

# ensure_packages [force]: 이미 맞게 설치돼 있으면 건너뛴다 (force를 주면 다시 맞춘다)
ensure_packages() {
  local npm node_dir
  if [ "${1:-}" != force ] && packages_current; then
    ok '✓ 봇에 필요한 패키지가 이미 설치돼 있습니다.'
    return 0
  fi
  node_dir=$(dirname "$NODE")
  npm="$node_dir/npm"
  if [ ! -x "$npm" ]; then
    npm=$(command -v npm 2>/dev/null)
    if [ -z "$npm" ]; then
      err 'npm을 찾을 수 없습니다. npm은 Node.js와 함께 설치됩니다 (우분투의 apt로 설치했다면: sudo apt install npm).'
      return 1
    fi
  fi
  say '봇에 필요한 패키지를 받습니다 (npm install). 1분쯤 걸릴 수 있습니다.'
  # 저장소에 없는 package-lock.json을 만들지 않는다: 만들어 두면 나중에 업데이트를 받을 때 걸릴 수 있다
  if ! (cd "$BOT_DIR" && PATH="$node_dir:$PATH" "$npm" install --no-audit --no-fund --no-package-lock); then
    err '패키지를 받지 못했습니다. 인터넷 연결을 확인하고 다시 해 보세요.'
    return 1
  fi
  # 다음에 견줄 수 있게 적어 둔다 (받을 패키지가 없어서 node_modules가 안 생겼으면 적지 못해도 된다)
  cp -f "$BOT_DIR/package.json" "$PKG_STAMP" 2>/dev/null
  ok '✓ 패키지를 설치했습니다.'
}

# ── 4. 설정 ──────────────────────────────────────────
# 물음에 답하며 .env를 만든다.
# 돌려주는 값: 0 = 설정이 있음(방금 만들었거나 전부터 있었음) · 1 = 저장하지 않고 끝남 · 3 = 물어볼 수 없어서 못 함
run_wizard() {
  local had=0 rc
  if [ -f "$BOT_DIR/.env" ]; then
    had=1
    ok '✓ 설정 파일(.env)이 이미 있습니다.'
    if ! confirm '설정을 바꿀까요? (봇 토큰, 작업 폴더, 코드 잠금 등)' N; then return 0; fi
  fi
  if [ "$ASK" != ask ]; then
    if [ "$had" = 1 ]; then return 0; fi
    warn '설정(봇 토큰 등)은 물음에 답해야 해서 여기서는 할 수 없습니다. 터미널에서 ./manage.sh setup 을 실행해 이어서 하세요.'
    return 3
  fi
  (cd "$BOT_DIR" && "$NODE" scripts/setup.js --no-next)
  rc=$?
  if [ "$rc" = 0 ]; then return 0; fi
  if [ "$had" = 1 ]; then
    say '설정은 바꾸지 않았습니다. 전에 저장한 설정 그대로 계속합니다.'
    return 0
  fi
  warn '설정을 저장하지 않아서 여기서 멈춥니다. 준비되면 ./manage.sh setup 을 다시 실행하세요.'
  return 1
}

# ── 5. Claude 로그인 ─────────────────────────────────
# .env의 AGENT_BACKEND가 local인지 본다 (내용은 화면에 찍지 않고 Node.js로 읽는다).
# 로컬 백엔드는 Claude Code 설치와 Claude 로그인이 필요 없다.
bot_uses_local() {
  local node=${NODE:-}
  if [ -z "$node" ]; then node=$(find_node 2>/dev/null) || return 1; fi
  (cd "$BOT_DIR" && "$node" -e 'const fs=require("fs"),{parseEnv}=require("util");try{const e=parseEnv(fs.readFileSync(process.argv[1],"utf8"));process.exit(String(e.AGENT_BACKEND||"").trim().toLowerCase()==="local"?0:1)}catch{process.exit(1)}' .env) >/dev/null 2>&1
}

local_backend_step() {
  ok '✓ 로컬 백엔드(AGENT_BACKEND=local)를 씁니다. Claude Code 설치와 로그인은 필요 없습니다.'
  say '  로컬 모델 서버(Basalt)를 먼저 켜 두세요. 연결 상태는 아래 설치 점검에서 확인합니다.'
}

# 봇이 Claude를 실행할 때와 같은 조건으로 로그인 여부를 본다 (.env에 넣은 로그인 정보도 본다)
claude_logged_in() { (cd "$BOT_DIR" && "$NODE" tools/selftest.mjs login) >/dev/null 2>&1; }

ensure_login() {
  if claude_logged_in; then
    ok '✓ Claude에 로그인돼 있습니다.'
    return 0
  fi
  warn 'Claude에 아직 로그인돼 있지 않습니다.'
  say '  봇은 이 컴퓨터에 로그인된 Claude Code(구독 계정)를 그대로 씁니다. 로그인은 한 번만 하면 됩니다.'
  say "  화면이 없는 서버라면: '$CLAUDE setup-token' 으로 만든 토큰을 .env에 CLAUDE_CODE_OAUTH_TOKEN=토큰 으로 넣는 방법도 있습니다 (docs/install.md)."
  if [ "$ASK" != ask ]; then
    say "  터미널에서 실행하세요:  $CLAUDE auth login"
    return 1
  fi
  if ! confirm '지금 로그인할까요? (브라우저가 열리거나, 브라우저에 붙여 넣을 주소가 나옵니다)' Y; then
    say "  나중에 하려면:  $CLAUDE auth login"
    return 1
  fi
  "$CLAUDE" auth login
  if claude_logged_in; then
    ok '✓ 로그인했습니다.'
    return 0
  fi
  warn "로그인을 확인하지 못했습니다. 나중에 다시 하려면:  $CLAUDE auth login"
  return 1
}

# ── 6. 켜기 ──────────────────────────────────────────
turn_on() {
  if [ "${CLAUDE_BOT_NO_START:-}" = 1 ]; then
    say '봇을 켜지 않고 끝냅니다 (CLAUDE_BOT_NO_START=1).'
    return 0
  fi
  if ! have pgrep || ! have ps; then
    warn '봇을 켜고 끄려면 ps와 pgrep이 필요합니다. procps 패키지를 설치한 뒤 ./manage.sh start 로 켜세요 (예: sudo apt install procps).'
    return 1
  fi
  if is_running; then
    say '봇이 켜져 있습니다. 바뀐 설정은 다시 켜야 적용됩니다.'
    if confirm '지금 다시 켤까요?' Y; then stop_bot && start_bot; fi
    return
  fi
  if is_installed; then
    # 이 폴더의 봇이 이미 자동 시작으로 등록돼 있다 (물어볼 수 없으면 켜지 않는다)
    if confirm '지금 봇을 켤까요?' Y; then start_bot; fi
    return
  fi
  if [ -f "$UNIT_FILE" ]; then
    # 다른 폴더의 봇이 등록돼 있다. 바꿔 등록하면 그 봇이 꺼지므로, 묻지 않고 진행할 때에도 바꾸지 않는다 (엔터만 쳤을 때의 답이 "아니오")
    warn "다른 폴더의 봇이 자동 시작으로 등록돼 있습니다 ($(unit_bot_dir)). 자동 시작은 한 폴더만 등록할 수 있습니다."
    if have_systemd && confirm '이 폴더의 봇으로 바꿔 등록할까요? (전에 등록한 폴더의 봇은 꺼집니다)' N; then
      install_autostart
      return
    fi
  elif have_systemd && confirm '컴퓨터를 켜면 봇이 자동으로 켜지게 등록할까요?' Y; then
    install_autostart
    return
  fi
  if confirm '지금 봇을 켤까요?' Y; then start_bot; fi
}

# ── 전체 흐름 ────────────────────────────────────────
setup_main() {
  title '==== Claude 디스코드 봇 설치·설정 도우미 ===='
  say "봇 폴더: $BOT_DIR"
  if [ "$(id -u)" = 0 ]; then
    warn '⚠ 관리자(root) 계정입니다. 봇이 시키는 작업도 관리자 권한으로 실행되므로, 일반 사용자 계정으로 설치하길 권합니다.'
  fi

  step 1 5 'Node.js'
  ensure_node || return 1
  if bot_uses_local; then
    step 2 5 '로컬 모델 서버'
    local_backend_step
  else
    step 2 5 'Claude Code'
    ensure_claude || return 1
  fi
  if ! have_git; then
    warn '⚠ git이 없습니다. 검토 기능과 업데이트에 필요하니 설치해 두세요 (우분투: sudo apt install git · macOS: xcode-select --install).'
  fi
  step 3 5 '봇에 필요한 패키지'
  ensure_packages || return 1
  step 4 5 '설정'
  run_wizard || return $?
  if bot_uses_local; then
    step 5 5 '로컬 모델 확인과 봇 켜기'
    ok '✓ 로컬 백엔드에서는 Claude 로그인을 하지 않습니다. 아래 설치 점검에서 로컬 모델 서버 연결을 확인합니다.'
  else
    step 5 5 'Claude 로그인과 봇 켜기'
    ensure_login || true
  fi

  title '설치 점검'
  if ! (cd "$BOT_DIR" && "$NODE" tools/selftest.mjs check); then
    # 토큰이 틀렸거나 로그인이 안 된 채로 켜면 봇이 바로 꺼지거나 답하지 못한다
    say ''
    warn '아직 고칠 것이 남아 있어서 봇을 켜지 않았습니다. 위의 ❌ 항목을 고친 뒤 ./manage.sh setup 을 다시 실행하세요.'
    return 1
  fi
  say ''
  if ! turn_on; then
    # 켜지지 않았는데 "끝났습니다"라고 하지 않는다
    say ''
    warn '봇을 켜지 못했습니다. 위의 안내와 로그를 확인한 뒤 ./manage.sh start 로 다시 켜 보세요.'
    return 1
  fi

  title '끝났습니다'
  if [ "${CLAUDE_BOT_NO_START:-}" != 1 ] && ! is_running; then
    say '  · 봇은 꺼져 있습니다. ./manage.sh start 로 켠 뒤, 디스코드에서 봇에게 DM으로  !도움말  을 보내 보세요.'
  else
    say '  · 디스코드에서 봇에게 DM으로  !도움말  을 보내 보세요.'
  fi
  say "  · 켜기·끄기·로그·설정 바꾸기·업데이트:  $BOT_DIR/manage.sh"
  say '  · 방금 Node.js나 Claude Code를 설치했다면, 터미널을 새로 열어야 node · claude 명령을 직접 쓸 수 있습니다.'
}

update_main() {
  local before after resumed pending
  title '==== 업데이트 ===='
  say "봇 폴더: $BOT_DIR"
  if ! have_git; then
    err 'git을 찾을 수 없습니다. 먼저 git을 설치하세요 (우분투: sudo apt install git · macOS: xcode-select --install).'
    return 1
  fi
  if [ ! -e "$BOT_DIR/.git" ]; then
    warn '이 폴더는 git으로 받은 것이 아니라서 여기서는 업데이트할 수 없습니다.'
    say '아래 한 줄을 실행하면, 설정(.env)과 기록은 그대로 두고 이 폴더를 새 버전으로 바꿉니다 (이 폴더가 ~/claude-discord-bot 이 아니면 앞에 CLAUDE_BOT_DIR=폴더 를 붙이세요):'
    say "  $INSTALL_ONE_LINER"
    return 1
  fi
  before=$(git -C "$BOT_DIR" rev-parse HEAD 2>/dev/null)
  say '새 버전이 있는지 확인합니다...'
  if ! git -C "$BOT_DIR" pull --ff-only; then
    err '새 버전을 받지 못했습니다.'
    say '인터넷 연결을 확인하세요. 봇 폴더의 파일을 직접 고쳤다면 그 때문일 수도 있습니다. 고친 파일:'
    git -C "$BOT_DIR" status --short | head -n 20
    return 1
  fi
  after=$(git -C "$BOT_DIR" rev-parse HEAD 2>/dev/null)
  # 받은 뒤 패키지를 맞추고 봇을 다시 켜기 전에 끊기면, 다음에는 "이미 최신"이라 봇이 옛 코드로 계속 돈다.
  # 그래서 다 끝날 때까지 받은 버전을 파일에 적어 두고(끝나면 비운다), 적혀 있으면 이어서 한다.
  resumed=''
  pending="$(git -C "$BOT_DIR" rev-parse --absolute-git-dir)/claude-bot-update"
  if [ "$before" != "$after" ]; then
    printf '%s\n' "$after" >"$pending"
  elif [ -n "$after" ] && [ "$(cat "$pending" 2>/dev/null)" = "$after" ]; then
    resumed=1
  fi
  if [ "$before" = "$after" ] && [ -z "$resumed" ]; then
    ok '✓ 이미 최신 버전입니다.'
    # 전에 패키지 설치가 중간에 실패했으면 여기서 다시 맞춘다
    if ! packages_current; then
      ensure_node || return 1
      ensure_packages || return 1
    fi
    return 0
  fi
  say ''
  if [ -n "$resumed" ]; then
    say '전에 받다가 멈춘 업데이트를 이어서 합니다.'
  else
    say '바뀐 내용:'
    git -C "$BOT_DIR" log --oneline --no-decorate "$before..$after" | head -n 15
  fi
  say ''
  ensure_node || return 1
  ensure_packages force || return 1
  if [ "${CLAUDE_BOT_NO_START:-}" = 1 ]; then
    : >"$pending"
    ok '✓ 새 버전을 받았습니다 (CLAUDE_BOT_NO_START=1 이라 봇은 건드리지 않습니다).'
    return 0
  fi
  if ! have pgrep || ! have ps; then
    : >"$pending"
    ok '✓ 새 버전을 받았습니다. 봇이 켜져 있었다면 다시 켜야 적용됩니다.'
    return 0
  fi
  if is_running; then
    say '새 버전을 적용하려고 봇을 다시 켭니다.'
    stop_bot || return 1 # 끄지 못했으면 옛 코드로 돌고 있다. 적어 둔 것을 비우지 않아서 다음에 이어서 한다
    : >"$pending"
    start_bot
  else
    : >"$pending"
    ok '✓ 새 버전을 받았습니다. 봇은 꺼져 있습니다 (./manage.sh start 로 켜세요).'
  fi
}

# 업데이트를 받으면 이 파일도 바뀔 수 있다. 끝까지 읽어 둔 뒤에 실행하도록 맨 아래 한 줄에서 부른다.
main() {
  case "${1:-setup}" in
  setup) setup_main ;;
  update) update_main ;;
  *)
    say '쓰는 법: ./manage.sh setup | update'
    return 2
    ;;
  esac
}
main "$@"; exit $?
