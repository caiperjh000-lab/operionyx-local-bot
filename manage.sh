#!/bin/sh
# 봇 관리 (리눅스·macOS): 설치·설정, 켜기, 끄기, 다시 켜기, 로그 보기, 자동 시작 등록/해제, 업데이트, 백업/복원
#   ./manage.sh          메뉴가 나옵니다
#   ./manage.sh setup    처음 설치할 때 (필요한 프로그램 확인 → 설정 → 켜기)
#   ./manage.sh backup   백업 만들기 (설정·상태·기억·작업 폴더)
#   ./manage.sh restore <백업.tar.gz>   백업에서 복원 (Linux로 옮길 때)
#   ./manage.sh start    바로 실행 (setup, update, install, uninstall, start, stop, restart, status, log, test, backup, restore, foreground)
# 실행 권한이 없다고 나오면  bash manage.sh  로 부르세요. 윈도우에서는 manage.bat을 씁니다.
SELF="$0"
while [ -L "$SELF" ]; do # 링크로 불렀어도 실제 파일이 있는 곳을 찾는다
  dir=$(cd -P "$(dirname "$SELF")" && pwd)
  SELF=$(readlink "$SELF")
  case "$SELF" in /*) ;; *) SELF="$dir/$SELF" ;; esac
done
if ! command -v bash >/dev/null 2>&1; then
  echo 'bash가 필요합니다. 먼저 bash를 설치하세요 (예: apk add bash).'
  exit 1
fi
exec bash "$(cd -P "$(dirname "$SELF")" && pwd)/scripts/linux-bot.sh" "$@"
