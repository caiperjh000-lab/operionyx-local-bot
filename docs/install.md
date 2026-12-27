# 설치 안내

처음부터 끝까지 10~15분쯤 걸립니다. 순서는 세 단계입니다.

1. **디스코드 봇 만들기**: 디스코드 개발자 포털에서 봇을 하나 만들고 토큰을 복사합니다.
2. **한 줄로 설치하기**: 명령 한 줄을 붙여 넣으면 필요한 프로그램 확인부터 봇 켜기까지 물어 가며 진행합니다.
3. **디스코드에서 확인하기**: 봇에게 DM으로 `!도움말`을 보내 봅니다.

- [준비물](#준비물)
- [1단계: 디스코드 봇 만들기](#1단계-디스코드-봇-만들기)
- [2단계: 한 줄로 설치하기](#2단계-한-줄로-설치하기)
- [3단계: 디스코드에서 확인하기](#3단계-디스코드에서-확인하기)
- [설치한 뒤: 켜기, 끄기, 업데이트](#설치한-뒤-켜기-끄기-업데이트)
- [예전에 받아 둔 봇 폴더가 있다면](#예전에-받아-둔-봇-폴더가-있다면)
- [설치 옵션](#설치-옵션)
- [직접 설치하기](#직접-설치하기)
- [화면이 없는 서버에서 로그인하기](#화면이-없는-서버에서-로그인하기)
- [지우기](#지우기)
- [설치가 안 될 때](#설치가-안-될-때)

## 준비물

| 준비물 | 설명 |
|---|---|
| PC | Windows 10·11, Linux(우분투 등), macOS 중 하나. 봇은 이 PC가 켜져 있는 동안 동작합니다 |
| Claude 구독 계정 | Claude Code를 쓸 수 있는 요금제 (Pro, Max 등). API 키는 필요 없습니다 |
| 디스코드 계정 | 봇을 초대할 서버도 하나 필요합니다. 없으면 디스코드 왼쪽의 `+` → "직접 만들기"로 나만 쓰는 서버를 만드세요 |
| 휴대폰 인증 앱 (권장) | Google Authenticator, Microsoft Authenticator 등. 코드 잠금을 켤 때 씁니다 |

아래 프로그램은 **설치 도우미가 확인하고, 없으면 물어본 뒤 설치**하므로 미리 준비하지 않아도 됩니다.

| 프로그램 | 필요한 버전 | 도우미가 설치하는 방법 |
|---|---|---|
| Git | 아무 버전 | Windows: winget · Linux: apt 등 배포판의 설치 도구 · macOS: 도우미가 설치하지 않고, 개발자 도구를 설치하라고 안내 |
| Node.js | Node.js 20.12 이상 | Windows: winget (LTS 버전) · Linux·macOS: nvm (내 계정에만 설치) |
| Claude Code | 2.1.259 이상 | 공식 설치 프로그램 (내 계정에만 설치) |

> 시작하기 전에 백신으로 PC 전체 검사를 한 번 하길 권합니다. PC에 정보 탈취형 악성코드가 있으면 봇 토큰이 새어 나갈 수 있습니다.

## 1단계: 디스코드 봇 만들기

브라우저에서 합니다.

1. <https://discord.com/developers/applications> 에 로그인하고 **New Application**을 누릅니다. 이름을 정하고 **Create**를 누릅니다.
2. 왼쪽 메뉴에서 **Bot**을 누르고 **Reset Token** → **Copy**로 토큰을 복사합니다.
   - 토큰은 한 번만 보여줍니다. 설치할 때 붙여 넣어야 하니 메모장에 잠깐 붙여 두세요.
   - 토큰은 봇의 비밀번호입니다. 다른 사람에게 보여주거나 채팅방, 깃허브에 올리면 안 됩니다.
3. 같은 화면 아래쪽에서 **Message Content Intent**를 켜고 **Save Changes**를 누릅니다. 꺼져 있으면 봇이 켜지자마자 꺼집니다.
4. 내 사용자 ID를 복사해 둡니다. 디스코드 앱에서 **설정 → 고급 → 개발자 모드**를 켠 뒤, 내 프로필을 눌러 **사용자 ID 복사**를 고릅니다. 숫자로 된 긴 번호입니다.

**봇을 서버에 초대하는 것은 2단계에서 합니다.** 설정을 저장하면 도우미가 초대 주소를 알려주고, 그 주소를 브라우저에 붙여 넣어 서버를 고르면 됩니다.

<details>
<summary>초대 주소를 직접 만들려면</summary>

개발자 포털의 **OAuth2 → URL Generator**에서 아래처럼 고르고, 아래쪽에 생긴 주소를 브라우저에서 엽니다.

- **Scopes**: `bot`, `applications.commands`
- **Bot Permissions**: `View Channels`, `Send Messages`, `Read Message History`
  - 봇은 모든 보고를 글(마크다운)로 보내므로 `Embed Links`(링크 첨부)는 필요 없습니다. 예전 버전에서 쓰던 권한입니다.
  - 역할별 이름 표시(선택 기능)를 쓸 계획이면 `Manage Webhooks`도 고릅니다. 나중에 서버 설정에서 켜도 됩니다.

</details>

## 2단계: 한 줄로 설치하기

### Windows

1. 시작 메뉴에서 **PowerShell**을 검색해 엽니다. 관리자 권한으로 열 필요는 없습니다.
2. 아래 한 줄을 붙여 넣고 엔터를 누릅니다.

```powershell
irm https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.ps1 | iex
```

봇은 `C:\Users\내이름\claude-discord-bot` 폴더에 설치됩니다.

### Linux · macOS

터미널을 열고 아래 한 줄을 붙여 넣습니다.

```bash
curl -fsSL https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | bash
```

`curl`이 없다고 나오면 `curl -fsSL` 자리에 `wget -qO-`를 넣어 같은 주소로 실행하세요. 봇은 `~/claude-discord-bot` 폴더에 설치됩니다. WSL을 쓴다면 WSL 터미널 안에서 이 방법을 그대로 따르면 됩니다.

### 설치하는 동안 묻는 것

화면에 나오는 물음에 답하면 됩니다. `[Y/n]`처럼 대문자로 적힌 쪽이 엔터만 쳤을 때의 답입니다. 아래 표의 위에서부터 차례로 진행합니다.

| 하는 일 | 물어보는 것 |
|---|---|
| Git 확인 | 없으면 "Git을 설치할까요?" (macOS에서는 묻지 않고 설치 방법을 안내한 뒤 멈춤) |
| 봇 내려받기 | (묻지 않음) |
| Node.js 확인 | 없거나 오래됐으면 "Node.js를 설치할까요?" |
| Claude Code 확인 | 없으면 "Claude Code를 설치할까요?" |
| 봇에 필요한 패키지 설치 | (묻지 않음. 1분쯤 걸립니다) |
| 설정 | 봇 토큰, 내 사용자 ID, 작업 폴더, 인증 앱 코드 잠금 ([설정 안내](settings.md)) |
| Claude 로그인 | 로그인이 안 돼 있으면 "지금 로그인할까요?" (브라우저가 열립니다) |
| 설치 점검 | (묻지 않음. 토큰, 권한, 로그인, 작업 폴더를 확인합니다) |
| 봇 켜기 | "PC를 켜면 봇이 자동으로 켜지게 등록할까요?" 또는 "지금 봇을 켤까요?" |

- **1단계에서 복사한 토큰과 사용자 ID는 "설정"에서 넣습니다.** 토큰은 붙여 넣어도 화면에 보이지 않습니다. 한 번만 붙여 넣고 엔터를 누르세요.
- 설정을 저장하면, 봇이 아직 어느 서버에도 없을 때 **초대 주소**가 나옵니다. 그 주소를 브라우저 주소창에 붙여 넣고 서버를 고른 뒤 "승인"을 누르세요.
- 프로그램(Git, Node.js, Claude Code)을 설치할 때는 **먼저 무엇을 어디서 받는지 알려주고 묻습니다.** "아니오"라고 답하면 직접 설치하는 방법을 알려주고 멈춥니다. 나중에 같은 줄을 다시 실행하면 이어서 합니다. 봇 자체와 봇에 필요한 패키지(npm)는 이 명령으로 설치하려는 것이므로 묻지 않고 받습니다.
- Windows에서 Git이나 Node.js를 설치할 때 "이 앱이 디바이스를 변경하도록 허용하시겠어요?"라는 창이 뜨면 **예**를 누르세요. Linux에서는 Git을 설치할 때와, 서버처럼 최소로 설치한 리눅스에서 Node.js가 쓰는 라이브러리(libatomic)를 설치할 때만 관리자 비밀번호(sudo)를 묻습니다. 두 경우 모두 실행할 명령을 먼저 보여주고 묻습니다.
- "설치 점검"에서 ❌가 나오면 봇을 켜지 않고 멈춥니다. 그 줄에 적힌 대로 고친 뒤 도우미를 다시 실행하세요 ([설치가 안 될 때](#설치가-안-될-때)).
- 다른 폴더의 봇이 이미 자동 시작으로 등록돼 있으면 "이 폴더의 봇으로 바꿔 등록할까요?"라고 따로 묻습니다. 엔터만 치면 바꾸지 않습니다 (바꾸면 전에 등록한 폴더의 봇이 꺼지기 때문입니다).
- 윈도우의 보안 설정(실행 정책 등)은 바꾸지 않습니다.

마지막에 `끝났습니다`가 나오면 설치가 끝난 것입니다. 봇이 켜지지 않았으면 `끝났습니다` 대신 까닭이 적힌 로그를 보여주고 멈춥니다.

## 3단계: 디스코드에서 확인하기

1. 디스코드에서 봇에게 DM으로 `!도움말`을 보냅니다. 명령어 목록이 오면 성공입니다.
2. 코드 잠금을 켰더라도 평시에는 코드가 필요 없습니다. `!잠금`으로 잠가 둔 상태라면 `!잠금해제 123456`처럼 인증 앱의 코드를 보내 푸세요.
3. `작업 폴더에 무슨 파일이 있는지 알려줘`처럼 말을 걸어 봅니다.

봇에게 DM을 보낼 수 없다면 봇이 아직 내 서버에 없는 것입니다. 위의 초대 주소로 먼저 초대하세요. 쓰는 방법은 [사용법](usage.md)에, 잘 동작하는지 한 번에 확인하는 방법은 [기능 시험](testing.md)에 있습니다.

## 설치한 뒤: 켜기, 끄기, 업데이트

봇 폴더의 관리 도구로 합니다. **Windows는 `manage.bat`을 더블클릭**하고, **Linux·macOS는 `./manage.sh`** 를 실행하면 메뉴가 나옵니다. 관리자 권한은 필요 없습니다.

| 메뉴 | 명령 (`manage.bat` 또는 `./manage.sh` 뒤에) | 하는 일 |
|---|---|---|
| 1. 켜기 | `start` | 창 없이 뒤에서 켭니다 |
| 2. 끄기 | `stop` | 끕니다. 하던 Claude 작업도 함께 멈춥니다 |
| 3. 다시 켜기 | `restart` | `.env`를 바꾼 뒤 적용할 때 씁니다 |
| 4. 로그 보기 | `log` | 봇이 남긴 기록(`logs` 폴더의 `bot.log`, `bot.err.log`)의 끝부분을 보여줍니다 |
| 5. 자동 시작 등록 | `install` | PC를 켜면 자동으로 켜지게 합니다 |
| 6. 자동 시작 해제 | `uninstall` | 봇을 끄고 등록을 지웁니다 (등록한 적이 없으면 아무것도 하지 않습니다) |
| 7. 기능 시험 | `test` | 설정 점검, 중재자를 포함한 흐름 시험, 실제 Claude 시험 ([기능 시험](testing.md)) |
| 8. 설치·설정 도우미 | `setup` | 빠진 프로그램을 채우고, 설정을 바꿉니다 (처음 설치할 때와 같은 도우미) |
| 9. 업데이트 | `update` | 새 버전을 받고, 패키지를 맞추고, 켜져 있던 봇을 다시 켭니다 |

- 지금 켜져 있는지만 보려면 `status`를 씁니다 (`manage.bat status`, `./manage.sh status`).
- 봇이 이미 켜져 있으면 하나 더 켜지 않습니다. 두 개가 켜지면 같은 메시지에 두 번 답하기 때문입니다.
- 인터넷이 아직 안 잡힌 채로 켜지면(PC를 켠 직후 등), 봇은 꺼지지 않고 잡힐 때까지 다시 시도합니다.
- 봇 폴더가 여러 개여도 됩니다. 관리 도구는 자기 폴더의 봇만 켜고 끕니다. 자동 시작은 PC에 하나만 등록되므로, 5번으로 등록하면 마지막에 등록한 폴더의 봇이 켜집니다 (전에 등록한 폴더의 봇은 꺼집니다).
- 인터넷에서 무언가를 받는 것은 8번(설치·설정 도우미)과 9번(업데이트)뿐입니다. 프로그램(Git, Node.js, Claude Code)은 받기 전에 묻습니다. 봇의 새 버전과 봇에 필요한 패키지는 그 메뉴를 고른 것이 곧 받겠다는 뜻이므로 묻지 않고 받습니다.

**업데이트.** 9번을 고르면 새 버전이 있는지 확인하고, 있으면 받아서 적용합니다. 설정(`.env`)과 기록은 그대로 둡니다. 봇 폴더의 파일을 직접 고친 것이 있어 새 버전과 겹치면, 덮어쓰지 않고 어떤 파일 때문인지 알려준 뒤 멈춥니다. 이미 최신 버전이어도, 봇에 필요한 패키지가 빠져 있거나 맞지 않으면 채워 줍니다.

<details>
<summary><b>Windows에서 알아둘 점</b></summary>

- 자동 시작은 윈도우 작업 스케줄러에 `ClaudeDiscordBot`이라는 이름으로 등록됩니다. 내 계정으로 로그인하면 30초 뒤 창 없이 켜집니다.
- 오류로 봇이 꺼지면 다시 켜지지는 않습니다. 디스코드에서 답이 없으면 `manage.bat` → 4번으로 로그를 보고 1번으로 켜세요.
- 창에서 직접 보며 켜고 싶으면 봇 폴더에서 명령 프롬프트를 열고 `manage.bat foreground`를 실행하세요. 창을 닫으면 봇도 꺼집니다.
- 봇은 `claude`를 PATH에서 먼저 찾고, 없으면 공식 설치 위치(`%USERPROFILE%\.local\bin\claude.exe`)에서 찾습니다. `npm install -g`로 설치한 Claude Code도 찾아 씁니다. 그래도 "배치 파일이라 직접 실행할 수 없습니다"가 나오면 공식 설치 프로그램으로 설치하거나, `.env`의 `CLAUDE_BIN`에 `claude.exe`의 전체 경로를 넣으세요.

</details>

<details>
<summary><b>Linux · macOS에서 알아둘 점</b></summary>

- 자동 시작은 systemd 사용자 서비스 `claude-discord-bot`으로 등록됩니다. 오류로 꺼지면 30초 뒤 다시 켭니다.
- 자동 시작을 등록하면 로그인하지 않아도(재부팅 직후, ssh를 끊은 뒤에도) 봇이 돕니다. 등록할 때 "로그인해 있는 동안에만 돕니다"라고 나오면 안내된 `sudo loginctl enable-linger 사용자이름`을 한 번 실행하세요.
- systemd를 쓸 수 없는 곳(macOS, 도커, WSL1 등)에서는 자동 시작 대신 `./manage.sh start`로 켭니다. 재시동한 뒤에는 다시 켜야 하고, Linux라면 cron으로 자동 시작을 대신할 수 있습니다 (`./manage.sh install`을 하면 넣을 한 줄을 알려줍니다).
- 자동 시작은 내 터미널의 PATH를 그대로 적어 두므로, nvm으로 설치한 Node.js나 `~/.local/bin`의 `claude`도 찾습니다. Node.js를 다른 버전으로 바꿨으면 `./manage.sh install`을 다시 하세요.
- 지금 터미널에서 보면서 켜려면 `./manage.sh foreground`를 씁니다. `Ctrl+C`로 끄면 하던 Claude 작업도 함께 멈춥니다.
- "실행 권한이 없다"고 나오면 `bash manage.sh`로 부르세요.
- 우분투·데비안의 apt로 설치한 nodejs는 버전이 낮을 수 있습니다(18). 그 경우 도우미가 nvm으로 새 버전을 설치할지 묻습니다.

</details>

## 예전에 받아 둔 봇 폴더가 있다면

압축 파일(ZIP)로 받았거나 복사해서 쓰던 봇 폴더는 9번(업데이트)을 쓸 수 없습니다. **한 줄 설치를 다시 실행하면** 그 폴더를 업데이트를 받을 수 있는 폴더로 바꿔 줍니다.

- 설정(`.env`)과 기록 파일(대화, 예약, 사용량, 로그), 내가 따로 넣어 둔 파일은 그대로 둡니다.
- 봇 파일(`bot.js` 등)은 새 버전으로 바꿉니다. 봇 파일을 직접 고친 것이 있으면 덮어쓰므로, 필요하면 먼저 복사해 두세요.
- 바꾸기 전에 "계속할까요?"라고 묻습니다.
- 봇 폴더가 기본 위치(`C:\Users\내이름\claude-discord-bot`, `~/claude-discord-bot`)가 아니면 아래 [설치 옵션](#설치-옵션)의 `CLAUDE_BOT_DIR`로 그 폴더를 알려주세요.
- 새 버전에서 없어진 파일은 지우지 않고 남겨 둡니다. 남아 있어도 동작에는 영향이 없습니다.
- 바꾸는 도중에 끊겼으면(인터넷이 끊기는 등) 같은 줄을 다시 실행하세요. 이어서 합니다.

봇과 상관없는 폴더(안에 `bot.js`가 없는 폴더)는 건드리지 않고 멈춥니다. git으로 관리하는 다른 프로젝트의 폴더여도 마찬가지입니다.

## 설치 옵션

한 줄 설치를 실행하기 전에 정해 두면 동작을 바꿀 수 있습니다. 보통은 필요 없습니다.

| 옵션 | 하는 일 |
|---|---|
| `CLAUDE_BOT_DIR` | 설치할 폴더 (기본: 홈 폴더의 `claude-discord-bot`) |
| `CLAUDE_BOT_BRANCH` | 받아 올 브랜치 (기본: 저장소의 기본 브랜치) |
| `CLAUDE_BOT_REPO` | 받아 올 저장소 주소 (이 저장소를 복사해서 쓰는 경우) |
| `CLAUDE_BOT_RAW` | Windows 전용. 한 줄 설치가 맨 처음 받는 설치 도우미 파일의 주소 (이 저장소를 복사해서 쓰는 경우. 아래 설명 참고) |
| `CLAUDE_BOT_YES=1` | 묻지 않고 기본 답으로 진행 (물어볼 수 없는 자동 실행용) |
| `CLAUDE_BOT_NO_START=1` | 봇을 켜지 않고, 자동 시작도 등록하지 않음 (설치만 확인할 때) |

```powershell
# Windows: 먼저 값을 정하고 한 줄 설치를 실행
$env:CLAUDE_BOT_DIR = 'D:\mybot'
irm https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.ps1 | iex
```

```bash
# Linux · macOS: 파이프 뒤의 bash 앞에 붙임
curl -fsSL https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | CLAUDE_BOT_DIR=~/mybot bash
```

- 키보드로 답할 수 없는 곳(다른 프로그램이 대신 실행하는 경우)에서 `CLAUDE_BOT_YES=1`이 없으면, 모든 물음에 "아니오"로 답한 것으로 봅니다. 그래서 프로그램을 설치하거나, 쓰던 폴더를 새 버전으로 바꾸거나, 봇을 켜지 않습니다. 묻지 않는 일(봇 내려받기와 봇에 필요한 패키지 설치)은 그대로 합니다.
- `CLAUDE_BOT_YES=1`로 진행할 때에도, 다른 폴더의 봇이 등록해 둔 자동 시작은 바꾸지 않습니다.
- 봇 토큰 같은 설정은 사람이 직접 넣어야 합니다. 그래서 묻지 않고 진행할 때 설정 파일(`.env`)이 없으면 설정 앞에서 멈추고, 이어서 할 방법을 알려줍니다.
- 도우미가 끝나며 돌려주는 값: `0` 끝까지 마침 · `1` 멈춤(고칠 것이 있거나 봇을 켜지 못함) · `3` 설정을 물어볼 수 없어서 멈춤.
- 이 저장소를 복사(fork)해서 쓴다면: Linux·macOS는 한 줄 설치의 주소만 내 저장소로 바꾸고 `CLAUDE_BOT_REPO`를 정하면 됩니다. Windows는 한 줄 설치가 설치 도우미 파일(`scripts/windows-setup.ps1`)을 먼저 받아서 실행하는데, `CLAUDE_BOT_RAW`를 정하지 않으면 이 파일을 이 저장소에서 받습니다. 내 저장소의 것을 쓰려면 `$env:CLAUDE_BOT_RAW = 'https://raw.githubusercontent.com/내계정/claude-discord-bot/main'`처럼 정하세요.

## 직접 설치하기

한 줄 설치를 쓰고 싶지 않을 때의 방법입니다.

**내려받기만 직접 하고, 나머지는 도우미에게 맡기기.** Git이 설치돼 있어야 합니다.

```bash
git clone https://github.com/caiperjh000-lab/claude-discord-bot.git
cd claude-discord-bot
```

그다음 Windows는 폴더의 `manage.bat`을 더블클릭해 **8. 설치·설정 도우미**를 고르고, Linux·macOS는 `./manage.sh setup`을 실행합니다. 한 줄 설치에서 봇을 내려받은 다음부터와 같습니다.

**전부 직접 하기.** 각 프로그램을 직접 설치하고 싶을 때입니다.

<details>
<summary><b>Windows (PowerShell)</b></summary>

```powershell
# 1. Git, Node.js 설치 (이미 있으면 건너뛰기). 설치한 뒤 PowerShell 창을 새로 여세요.
winget install --id Git.Git --exact
winget install --id OpenJS.NodeJS.LTS --exact

# 2. Claude Code 설치와 로그인 (설치한 뒤 창을 새로 여세요)
irm https://claude.ai/install.ps1 | iex
claude auth login

# 3. 봇 내려받기
git clone https://github.com/caiperjh000-lab/claude-discord-bot.git
cd claude-discord-bot

# 4. 패키지 설치와 설정
npm.cmd install
npm.cmd run setup

# 5. PC를 켜면 자동으로 켜지게 등록하고, 지금 켜기
.\manage.bat install
```

PowerShell에서 `npm`이 "이 시스템에서 스크립트를 실행할 수 없으므로"라며 막히면 위처럼 `npm.cmd`라고 치세요. 윈도우 설정을 바꾸지 않아도 됩니다.

</details>

<details>
<summary><b>Linux · macOS</b></summary>

```bash
# 1. Git과 Node.js 20.12 이상 설치 (이미 있으면 건너뛰기)
#    우분투: sudo apt install -y git curl      macOS: xcode-select --install
#    Node.js는 https://nodejs.org/ko/download 의 안내를 따르세요.
node --version              # v20.12 이상인지 확인

# 2. Claude Code 설치와 로그인
curl -fsSL https://claude.ai/install.sh | bash
claude auth login

# 3. 봇 내려받기
git clone https://github.com/caiperjh000-lab/claude-discord-bot.git
cd claude-discord-bot

# 4. 패키지 설치와 설정
npm install
npm run setup

# 5. 컴퓨터를 켜면 자동으로 켜지게 등록하고, 지금 켜기 (macOS는 ./manage.sh start)
./manage.sh install
```

</details>

설치 명령이 바뀌었을 수 있으니, 안 되면 [Claude Code 설치 문서](https://code.claude.com/docs/ko/setup)와 [Node.js 내려받기](https://nodejs.org/ko/download)를 확인하세요. 관리 도구 없이 지금 터미널에서 바로 켜려면 봇 폴더에서 `npm start`를 씁니다 (터미널을 닫으면 봇도 꺼집니다).

## 화면이 없는 서버에서 로그인하기

브라우저를 열 수 없는 서버에서는 구독 토큰으로 로그인할 수 있습니다.

1. 그 서버에서 `claude setup-token`을 실행하고, 화면의 안내대로 다른 기기의 브라우저에서 로그인합니다. 끝나면 토큰이 나옵니다.
2. 봇 폴더의 `.env`에 아래 한 줄을 추가합니다.
   ```ini
   CLAUDE_CODE_OAUTH_TOKEN=받은 토큰
   ```
3. `./manage.sh setup`을 다시 실행하면 로그인된 것으로 확인하고 이어서 진행합니다.

이 토큰도 봇 토큰처럼 비밀입니다. 다른 곳에 올리지 마세요.

## 지우기

1. 봇을 끕니다: Windows는 `manage.bat` → **2. 끄기**, Linux·macOS는 `./manage.sh stop`.
2. 자동 시작을 등록했다면 해제합니다: Windows는 `manage.bat` → **6. 자동 시작 해제**, Linux·macOS는 `./manage.sh uninstall`.
3. 봇 폴더(`claude-discord-bot`)를 지웁니다. 설정과 봇 토큰도 이 폴더에 있으므로 함께 지워집니다.
4. 봇을 더 쓰지 않을 거라면 디스코드 개발자 포털에서 그 앱을 지우거나 **Reset Token**으로 토큰을 못 쓰게 만드세요.

작업 폴더(`claude-workspace`)는 내 작업물이므로 자동으로 지우지 않습니다. Git, Node.js, Claude Code도 다른 곳에서 쓸 수 있으므로 그대로 둡니다. 필요 없으면 Windows는 **설정 → 앱**에서, Linux·macOS는 설치한 방법대로 지우세요.

## 설치가 안 될 때

| 화면에 나온 말 | 해결 |
|---|---|
| `Install failed: ...` (Windows, 빨간 글씨) | 인터넷 연결을 확인하고 같은 줄을 다시 실행하세요 |
| `https://git-scm.com/download/win 에서 받아 설치한 뒤 다시 실행하세요` | 윈도우의 설치 도구(winget)가 없는 PC입니다. 안내된 주소에서 직접 받아 설치한 뒤 같은 줄을 다시 실행하세요. Node.js도 같은 식으로 안내합니다 |
| `폴더가 이미 있고 비어 있지 않습니다` | 그 폴더가 이 봇의 폴더가 아닙니다(안에 `bot.js`가 없음). [설치 옵션](#설치-옵션)의 `CLAUDE_BOT_DIR`로 다른 폴더를 정하세요. 전에 봇을 받다가 끊겨서 남은 폴더라면 그 폴더를 지우고 다시 실행하세요 |
| `봇을 켜지 못했습니다` | 바로 위에 나온 로그에 까닭이 적혀 있습니다. 고친 뒤 관리 도구의 **1. 켜기**(`./manage.sh start`)로 다시 켜세요. 로그의 뜻은 [README의 "문제가 생기면"](../README.md#문제가-생기면)에 있습니다 |
| `Node.js를 켜는 데 필요한 라이브러리(libatomic.so.1)가 이 컴퓨터에 없습니다` (Linux) | 서버나 컨테이너처럼 최소로 설치한 리눅스에서 나옵니다. 이어서 나오는 "빠진 라이브러리를 설치할까요?"에 `y`라고 답하면 됩니다. 직접 하려면 우분투·데비안은 `sudo apt install libatomic1`을 실행한 뒤 도우미를 다시 실행하세요 |
| `Claude Code를 설치하지 못했습니다` | 잠시 뒤 다시 하거나 [Claude Code 설치 문서](https://code.claude.com/docs/ko/setup)의 방법으로 설치한 뒤 도우미를 다시 실행하세요 |
| `❌ 디스코드가 토큰을 거부했습니다` | 개발자 포털에서 **Reset Token**으로 새 토큰을 받고, 도우미를 다시 실행해 "설정을 바꿀까요?"에 `y` → 새 토큰을 넣으세요 |
| `❌ Message Content Intent가 꺼져 있습니다` | 개발자 포털 → Bot → **Message Content Intent**를 켜고 **Save Changes** → 도우미를 다시 실행하세요 |
| `❌ Claude에 로그인돼 있지 않습니다` | 터미널(Windows는 명령 프롬프트)에서 `claude auth login`을 한 뒤 도우미를 다시 실행하세요 |
| `설정(봇 토큰 등)은 물음에 답해야 해서 여기서는 할 수 없습니다` | 키보드로 답할 수 없는 곳에서 실행했습니다. Windows는 `manage.bat` 더블클릭 → 8번, Linux·macOS는 터미널에서 `./manage.sh setup` |
| `자동 시작을 등록하지 못했습니다` (Linux) | systemd를 쓸 수 없는 환경입니다. `./manage.sh start`로 켜고, 안내된 cron 한 줄을 쓰세요 |
| `ps와 pgrep이 필요합니다` (Linux) | `sudo apt install procps`처럼 procps 패키지를 설치하세요 |

"도우미를 다시 실행"은 Windows는 `manage.bat` 더블클릭 → **8번**, Linux·macOS는 `./manage.sh setup`입니다. 한 줄 설치를 다시 실행해도 됩니다. 이미 된 단계는 건너뜁니다.

봇을 켠 뒤에 생기는 문제(답이 없음, 인증 오류 등)는 [README의 "문제가 생기면"](../README.md#문제가-생기면)을 보세요.
