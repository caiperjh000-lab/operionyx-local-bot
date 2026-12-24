#!/usr/bin/env bash
# Claude 디스코드 봇 한 줄 설치 (리눅스·macOS). 터미널에 아래 한 줄을 붙여 넣으면 됩니다.
#
#   curl -fsSL https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | bash
#   wget -qO- https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | bash     (curl이 없을 때)
#
# 하는 일
#   1. git이 있는지 확인 (없으면 물어본 뒤 설치)
#   2. 봇을 ~/claude-discord-bot 폴더에 내려받기 (이미 있으면 새 버전으로 바꿈. 설정과 기록은 그대로)
#      이 봇의 폴더가 아닌 폴더(안에 bot.js가 없는 폴더)는 건드리지 않는다
#   3. 설치·설정 도우미 실행 (scripts/linux-setup.sh): Node.js·Claude Code 확인 → 패키지 설치 → 설정 → Claude 로그인 → 켜기
#
# 바꿀 수 있는 것 (명령 앞에 붙이는 환경변수. 파이프 뒤의 bash 앞에 붙입니다:  curl ... | CLAUDE_BOT_DIR=~/mybot bash)
#   CLAUDE_BOT_DIR=폴더       받을 폴더 (기본: ~/claude-discord-bot)
#   CLAUDE_BOT_REPO=주소      받아 올 저장소 (기본: 이 저장소)
#   CLAUDE_BOT_BRANCH=이름    받아 올 브랜치 (기본: 저장소의 기본 브랜치)
#   CLAUDE_BOT_YES=1          묻지 않고 기본 답으로 진행 (물어볼 수 없는 자동 실행용)
#
# 받는 도중에 끊겨도 반쯤 받은 내용이 실행되지 않도록, 모든 일을 함수 안에 두고 맨 끝에서 부른다.
set -u

main() {
  local dir repo branch tty=0 sudo cmd here="" fresh

  dir=${CLAUDE_BOT_DIR:-$HOME/claude-discord-bot}
  repo=${CLAUDE_BOT_REPO:-https://github.com/caiperjh000-lab/claude-discord-bot.git}
  branch=${CLAUDE_BOT_BRANCH:-}
  # 받아 둔 봇 폴더 안에서 이 파일을 직접 실행했으면(./install.sh) 그 폴더에 설치한다
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  fi
  if [ -z "${CLAUDE_BOT_DIR:-}" ] && [ -n "$here" ] && [ -f "$here/bot.js" ]; then dir=$here; fi

  # 'curl … | bash'로 실행하면 키보드 입력이 이 스크립트 내용으로 대체돼 있다. 물음은 터미널에서 직접 읽는다.
  if (exec </dev/tty) 2>/dev/null; then tty=1; fi

  say() { printf '%s\n' "$*"; }
  have() { command -v "$1" >/dev/null 2>&1; }
  # git은 실제로 돌려 본다: macOS에는 개발자 도구를 설치하기 전에도 git이라는 이름의 껍데기가 있다
  have_git() { git --version >/dev/null 2>&1; }
  # 예/아니오를 묻는다 (엔터만 치면 예)
  confirm() {
    local a
    if [ "${CLAUDE_BOT_YES:-}" = 1 ]; then
      say "$1 → 예 (묻지 않고 진행)"
      return 0
    fi
    if [ "$tty" != 1 ]; then
      # 물어볼 수 없으면 묻는 일은 하지 않는다 (git을 설치하거나, 쓰던 폴더를 바꾸지 않는다)
      say "$1 → 건너뜀 (물어볼 수 없는 환경)"
      say '터미널에서 직접 실행한 것이 아니라서 물어볼 수 없습니다. 묻지 않고 진행하려면 bash 앞에 CLAUDE_BOT_YES=1 을 붙여 다시 실행하세요.'
      return 1
    fi
    while :; do
      read -r -p "$1 [Y/n] " a </dev/tty || return 1
      case "$a" in
      '' | [yY] | [yY][eE][sS] | ㅛ | 예 | 네 | 응) return 0 ;;
      [nN] | [nN][oO] | ㅜ | 아니오 | 아니요 | 아니) return 1 ;;
      esac
      say 'y 또는 n으로 답해 주세요.'
    done
  }

  say ''
  say '==== Claude 디스코드 봇 설치 ===='
  say "받을 폴더: $dir"

  # ── 1. git ──
  if ! have_git; then
    say ''
    say 'git이 설치돼 있지 않습니다. 봇을 내려받고 업데이트하는 데 필요합니다.'
    if [ "$(uname -s)" = Darwin ]; then
      say 'macOS에서는 개발자 도구를 설치하면 git이 함께 설치됩니다.'
      say '설치를 묻는 창이 떴으면 [설치]를 누르고, 뜨지 않았으면 터미널에서  xcode-select --install  을 실행하세요.'
      say '설치가 끝난 뒤 이 명령을 다시 실행하세요.'
      return 1
    fi
    cmd=""
    if have apt-get; then
      cmd='apt-get update && apt-get install -y git'
    elif have dnf; then
      cmd='dnf install -y git'
    elif have yum; then
      cmd='yum install -y git'
    elif have pacman; then
      cmd='pacman -Sy --noconfirm git'
    elif have zypper; then
      cmd='zypper --non-interactive install git'
    elif have apk; then
      cmd='apk add git'
    fi
    if [ -z "$cmd" ]; then
      say '이 배포판에서 git을 설치하는 방법을 모릅니다. git을 직접 설치한 뒤 이 명령을 다시 실행하세요.'
      return 1
    fi
    sudo=""
    if [ "$(id -u)" != 0 ]; then
      if ! have sudo; then
        say "관리자 계정으로 다음을 실행한 뒤, 이 명령을 다시 실행하세요:  $cmd"
        return 1
      fi
      sudo="sudo "
    fi
    say "다음 명령으로 설치합니다:  ${sudo}sh -c '$cmd'"
    if [ -n "$sudo" ]; then say '(관리자 권한이 필요해서 비밀번호를 물을 수 있습니다. git 설치에만 씁니다.)'; fi
    if ! confirm 'git을 설치할까요?'; then
      say 'git을 직접 설치한 뒤 이 명령을 다시 실행하세요.'
      return 1
    fi
    if [ -n "$sudo" ]; then sudo sh -c "$cmd"; else sh -c "$cmd"; fi
    if ! have_git; then
      say 'git을 설치하지 못했습니다. 직접 설치한 뒤 이 명령을 다시 실행하세요.'
      return 1
    fi
  fi

  # ── 2. 봇 내려받기 ──
  # 쓰던 봇 폴더를 업데이트를 받을 수 있는 폴더(git 저장소)로 바꾼다.
  # 전에 바꾸다가 끊긴 폴더에서 다시 해도 되게, 이미 해 둔 것이 있으면 그 위에 이어서 한다.
  adopt() {
    git -C "$dir" init -q || return 1
    git -C "$dir" remote remove origin 2>/dev/null
    git -C "$dir" remote add origin "$repo" || return 1
    if ! git -C "$dir" fetch -q origin; then
      say '저장소에서 받아 오지 못했습니다. 인터넷 연결을 확인하고 다시 실행하세요.'
      return 1
    fi
    if [ -z "$branch" ]; then
      branch=$(git -C "$dir" ls-remote --symref origin HEAD | sed -n 's|^ref: refs/heads/\(.*\)[[:space:]]HEAD$|\1|p')
    fi
    if [ -z "$branch" ] || ! git -C "$dir" checkout -q -f -B "$branch" --track "origin/$branch"; then
      say '새 버전으로 바꾸지 못했습니다.'
      return 1
    fi
  }

  say ''
  if [ -d "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then
    # 비어 있지 않은 폴더는 이 봇의 폴더일 때만 건드린다 (.git이 있어도 다른 프로젝트의 폴더일 수 있다)
    if [ ! -f "$dir/bot.js" ] || [ ! -f "$dir/package.json" ]; then
      say "폴더가 이미 있고 비어 있지 않습니다: $dir"
      say '이 봇의 폴더가 아니어서(bot.js가 없음) 건드리지 않았습니다. 전에 받다가 끊긴 폴더라면 지운 뒤 다시 실행하세요.'
      say '다른 폴더에 받으려면 bash 앞에 CLAUDE_BOT_DIR=다른폴더 를 붙여 다시 실행하세요.'
      return 1
    fi
    # 받아 둔 내용(커밋)이 있어야 git으로 받은 폴더다. .git만 있고 비어 있으면 전에 바꾸다가 끊긴 폴더다.
    if [ -e "$dir/.git" ] && git -C "$dir" rev-parse -q --verify HEAD >/dev/null 2>&1; then
      say "이미 받아 둔 봇이 있습니다. 새 버전이 있는지 확인합니다: $dir"
      if ! git -C "$dir" pull --ff-only; then
        say '⚠ 새 버전을 받지 못했습니다 (인터넷 연결, 또는 직접 고친 파일 때문일 수 있습니다). 지금 있는 버전으로 계속합니다.'
      fi
    else
      # 압축 파일로 받았거나 복사해 둔 봇 폴더: 설정과 기록은 그대로 두고, 업데이트를 받을 수 있는 폴더로 바꾼다
      say "봇 폴더가 이미 있지만 git으로 받은 것이 아닙니다: $dir"
      say '설정(.env)과 기록 파일은 그대로 두고, 봇 파일만 새 버전으로 바꿉니다.'
      say '봇 파일(bot.js 등)을 직접 고친 것이 있으면 새 버전으로 덮어씁니다.'
      if ! confirm '계속할까요?'; then return 1; fi
      fresh=1
      if [ -e "$dir/.git" ]; then fresh=0; fi
      if ! adopt; then
        # 바꾸지 못했으면 처음대로 돌려놓는다 (이번에 만든 .git만 지운다. 전부터 있던 것은 두고, 다음에 이어서 한다)
        if [ "$fresh" = 1 ]; then rm -rf "$dir/.git"; fi
        return 1
      fi
      say '새 버전으로 바꿨습니다.'
    fi
  else
    say "봇을 내려받습니다: $repo"
    if [ -n "$branch" ]; then
      git clone --branch "$branch" "$repo" "$dir" || return 1
    else
      git clone "$repo" "$dir" || return 1
    fi
  fi

  # ── 3. 설치·설정 도우미 ──
  if [ ! -f "$dir/scripts/linux-setup.sh" ]; then
    say "받은 버전에 설치 도우미가 없습니다 ($dir/scripts/linux-setup.sh). 저장소의 README를 따라 직접 설치하세요."
    return 1
  fi
  if [ "$tty" = 1 ]; then
    exec bash "$dir/scripts/linux-setup.sh" setup </dev/tty
  fi
  exec bash "$dir/scripts/linux-setup.sh" setup </dev/null
}

main "$@"
