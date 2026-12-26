# OPERIONYX Local Bot (Qwen4 + Basalt)

> 🧪 **테스트 버전 안내:** 이 모델(Qwen4 / Basalt 로컬 백엔드)은 **테스트 버전**입니다. 기능과 동작이 예고 없이 바뀔 수 있으니, 중요한 작업은 결과를 직접 확인하세요.

**Claude Code CLI나 Claude 구독 없이, 내 PC의 로컬 모델(Qwen4 / Basalt)로 동작하는 디스코드 AI 에이전트 봇**입니다.

디스코드 DM이나 서버 채널에서 말을 걸면 로컬 OpenAI 호환 서버(`http://127.0.0.1:8080/v1`)의 `qwen4`가 도구를 사용해 작업 폴더의 파일을 읽고, 고치고, 테스트하고, 결과를 보고합니다. 대화·진행 상황·검토·예약·기억은 모두 디스코드에서 그대로 씁니다.

- 저장소: <https://github.com/caiperjh000-lab/operionyx-local-bot>
- 기반: [OPERIONYX Demo](https://github.com/caiperjh000-lab/claude-discord-bot)의 기능을 유지하면서 로컬 백엔드(`AGENT_BACKEND=local`)를 추가한 버전입니다.
- 로컬 백엔드는 Claude Code 실행 파일도, Anthropic API 키도, Claude 구독도 사용하지 않습니다. (디스코드와의 통신은 인터넷을 사용합니다.)

```text
나   temp-converter.js에 화씨 변환 함수를 추가해줘
봇   🧭 temp-converter.js와 시험 파일을 먼저 확인하겠습니다.
봇   화씨 변환 함수와 테스트를 추가했습니다. 테스트 4개가 모두 통과했습니다.
```

## 할 수 있는 일

- **말로 일 시키기**: DM이나 멘션으로 "이 오류 고쳐줘", "테스트 추가해줘"라고 보내면 됩니다. 이미지를 첨부하면 로컬 모델이 열어 봅니다.
- **먼저 알려주는 봇**: 시작할 때 무엇을 하려는지, 길어지면 진행 상황을, 끝나면 결과를 묻지 않아도 올립니다.
- **검토까지 맡기기**: `!검토`를 붙이면 오너가 작업하고, 리뷰어가 검사하고, 의견이 갈리면 중재자가 판정합니다. 끝나면 완료인지 미완료인지 밝힙니다.
- **예약 작업**: `!예약 평일 09:00 할 일`처럼 정해 두면 그 시각에 일하고 결과를 올립니다.
- **오래 남는 기억**: `!기억`으로 대화가 바뀌어도 남는 기억을 보고, 고치고, 지웁니다. 기억은 `G:\ai\memory` 같은 일반 `.md` 파일로 저장됩니다.
- **한국어 명령어**: 디스코드 입력창에 `/`를 치면 한국어 명령어 목록이 설명과 함께 뜹니다.
- **디스코드 서버 관리**: `!서버`·`!공지`·`!채널잠금`·`!슬로우`·`!역할`·`!타임아웃`·`!킥`·`!밴`으로 서버 정보 조회, 공지, 채널/역할/모더레이션을 관리합니다 (소유자 전용, 감사 로그 기록).
- **다른 사용자와 기본 대화**: `GUEST_CHAT=true`이면 허용 목록에 없는 서버 멤버도 멘션·DM·`/작업`으로 로컬 모델과 도구 없는 기본 대화를 할 수 있습니다.
- **학습하는 봇**: `배워: 내용`, `!지식 추가 질문 | 답변`, `!학습 자료`, `!학습 URL`, `KNOWLEDGE_DIR` 폴더로 생활·전문 과목·코딩 지식을 가르치면 봇이 관련 자료를 찾아 답합니다. `!금지어`·`!차단도메인`으로 학습한 규칙은 자동 모더레이션에 바로 적용되고, `!학습 내보내기`로 파인튜닝용 초안 데이터를 만들 수 있습니다 (모두 소유자 전용).
- **자동 서버 관리**: `AUTOMOD=true`이면 초대 링크·금지어·도배를 자동으로 감지해 메시지를 지우고(설정 시) 타임아웃합니다. `WELCOME_CHANNEL_ID`·`AUTO_ROLE_IDS`·`LEAVE_LOG_CHANNEL_ID`로 자동 환영·자동 역할·퇴장 기록도 켤 수 있습니다.
- **안전장치**: 작업 폴더 밖과 `.env` 같은 비밀 파일은 막혀 있고, 허용한 도구와 승인 규칙 안에서만 실행합니다. 게스트 대화와 서버 관리 권한은 따로 막혀 있습니다.
- **선택 기능**: 명령을 디스코드 버튼으로 허용·거부하기, 오너·리뷰어·중재자를 각자의 이름으로 보이기, 다른 기기(우분투 등)에 접속해 관리하기.

## 동작 구조

```text
Discord
   │  메시지 · 슬래시 명령 · 버튼 · 첨부 이미지
   ▼
bot.js  (권한 · 승인 · 검토/중재 · 예약 · 기억 · 진행 표시)
   │  OpenAI 호환 Chat Completions + 도구 호출
   ▼
local-agent.js  (Read · Write · Edit · Glob · Grep · Bash · WebSearch · WebFetch)
   │  HTTP  http://127.0.0.1:8080/v1
   ▼
Basalt 서버  ──  Qwen4 (qwen4, 262144 컨텍스트, 이미지 입력 지원)
```

- `AGENT_BACKEND=local`이면 오너·리뷰어·중재자·예약 작업이 모두 `LOCAL_MODEL`(기본 `qwen4`)을 씁니다. `MODEL`·`REVIEW_MODEL`·`ARBITER_MODEL`·`SCHEDULE_MODEL`은 무시됩니다.
- 기존 Claude Code 백엔드(`AGENT_BACKEND=claude`)도 코드에 그대로 남아 있습니다. 이 저장소의 기본 실행 설정은 로컬 백엔드입니다.
- 로컬 백엔드에서 샌드박스(`SANDBOX=true`)는 지원하지 않습니다.

> ℹ️ **오너·리뷰어·중재자 역할은 어떻게 동작하나요?**
> 현재 설정(`REVIEW_MODE=command`)에서는 **일반 메시지에는 오너만 답합니다.** 리뷰어는 `!검토 작업내용`(또는 `/검토`)처럼 **`!검토`를 붙인 작업에서만** 실행되고, 중재자는 오너와 리뷰어의 의견이 갈리거나 진전이 없을 때만 호출됩니다. 리뷰어가 바로 승인하면 중재자 없이 끝납니다.
> 로컬 모델은 자기 봇의 역할 구조를 시스템 지침으로 알지 못하므로, 대화 중에 "오너·검토자·중재자 기능이 되냐"고 물으면 부정확하게 답할 수 있습니다. 실제 동작은 `!검토 ...` 명령과 `node tools/selftest.mjs real` 결과로 확인하세요.
> 2026-12-24 기준 이 PC에서 실제 로컬 모델(`qwen4`)로 오너 답변 → 리뷰어 검토·승인 → 중재자 `ACCEPT` 판정 → 오너 테스트 실행까지 4개 항목 모두 통과했습니다.

## 준비물

| 준비물 | 설명 |
|---|---|
| PC | Windows 10·11, Linux, macOS. 봇은 이 PC가 켜져 있는 동안 동작합니다 |
| Node.js | **Node.js 20.12 이상** |
| Git | 저장소 받기와 작업 폴더 변경 확인용 |
| Basalt + Qwen4 | `http://127.0.0.1:8080/v1`에서 OpenAI 호환 API 제공. `GET /health`가 `status: "ok"`, `loaded: true`를 돌려주면 준비 완료 |
| 디스코드 봇 | 디스코드 개발자 포털에서 만든 봇 토큰, **Message Content Intent** 켬, 내 사용자 ID |
| 휴대폰 인증 앱 (권장) | `TOTP_SECRET` 코드 잠금을 켤 때 사용 |

> 원본 Claude Code 백엔드(`AGENT_BACKEND=claude`)를 쓰려면 **Claude Code 2.1.259 이상**과 Claude 구독 계정이 추가로 필요합니다. 로컬 백엔드에는 필요하지 않습니다.

### Basalt 서버 켜기

Basalt가 `G:\ai\engine\basalt`에 설치돼 있고 `G:\ai\setup\run_serve.ps1`이 준비돼 있다면:

```powershell
Start-Process powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','G:\ai\setup\run_serve.ps1'
Invoke-RestMethod http://127.0.0.1:8080/health
```

`status: ok`, `model: qwen4`, `loaded: true`, `max_context: 262144`가 나오면 됩니다. PC를 재부팅하면 Basalt 서버도 다시 켜야 합니다.

## 설치와 실행

### 1. 저장소 받기

```powershell
git clone https://github.com/caiperjh000-lab/operionyx-local-bot.git
cd operionyx-local-bot
npm install
Copy-Item .env.example .env
```

Linux·macOS에서는 `cp .env.example .env`를 씁니다.

### 2. `.env` 설정

`.env`를 열어 아래 항목을 채웁니다. 비밀값(토큰)은 절대 채팅·깃허브·스크린샷에 남기지 마세요.

```ini
# 디스코드
DISCORD_BOT_TOKEN=내_봇_토큰
ALLOWED_USER_IDS=내_디스코드_사용자_ID
ALLOWED_CHANNEL_IDS=멘션_없이_답할_채널_ID   # 선택, 비워도 됨

# 에이전트 백엔드: 로컬 모델
AGENT_BACKEND=local
LOCAL_BASE_URL=http://127.0.0.1:8080/v1
LOCAL_MODEL=qwen4
LOCAL_CONTEXT_WINDOW=262144
LOCAL_MEMORY_DIR=G:\ai\memory

# 작업 폴더 (봇 폴더·상태 폴더와 다른 폴더여야 함)
WORKING_DIR=G:\ai\workspace
STATE_DIR=.

# 도구와 검토 (WebSearch,WebFetch는 필요할 때만 추가)
ALLOWED_TOOLS=Read,Edit,Write,Glob,Grep,Bash(npm test),Bash(node --test *),WebSearch,WebFetch
REVIEW_MODE=command
REVIEW_TOOLS=Read,Glob,Grep
ARBITER_MODE=on
PERSONAS=on
APPROVALS=false
SANDBOX=false

# 다른 사용자와의 기본 대화 (도구·파일·기억 접근 없음, 선택)
GUEST_CHAT=true
GUEST_DAILY_LIMIT=30
```

- **Windows 경로**는 큰따옴표 없이 적거나 작은따옴표로 감싸세요. 큰따옴표로 감싸면 `\n`이 줄바꿈으로 바뀌어 봇이 켜지지 않습니다.
- `WORKING_DIR`은 git 저장소로 만들어 두면 변경 내역 확인과 검토가 수월합니다 (`git init` 후 첫 커밋).
- `ALLOWED_TOOLS`에 `Bash(...)`를 넣을 때는 반드시 범위를 지정하세요. 비밀번호·토큰 같은 값은 `DENY_RULES`와 기본 차단 규칙이 막아 줍니다.
- 전체 설정 항목과 설명은 [.env.example](.env.example)과 [설정 안내](docs/settings.md)에 있습니다.

### 3. 점검하고 켜기

```powershell
# 설정·Basalt 연결·작업 폴더 점검
node tools/selftest.mjs check

# 봇 켜기 (터미널에서 바로 보며 실행)
npm start
```

로그에 아래처럼 나오면 정상입니다.

```text
[INFO] 로그인: OPERIONYX#2106 (허용 사용자 1명, ... 백엔드 local, 모델 qwen4 (http://127.0.0.1:8080/v1), ...)
[INFO] 슬래시 명령어 13개 등록 (/도움말, /검토 …)
```

디스코드에서 봇에게 DM으로 `!도움말`을 보내 보세요. 카드가 오면 성공입니다.
(코드 잠금을 켰다면 먼저 `!잠금해제 123456`처럼 인증 앱의 코드를 보냅니다.)

### 4. 창 없이 켜고 자동 시작하기

Windows에서는 봇 폴더의 `manage.bat`을 더블클릭하면 메뉴가 나옵니다.

| 메뉴 | 하는 일 |
|---|---|
| 1. 켜기 · 2. 끄기 · 3. 다시 켜기 | 봇을 뒤에서 켜고 끕니다. `.env`를 바꾼 뒤에는 3번으로 적용합니다 |
| 4. 로그 보기 | `logs/bot.log`와 `logs/bot.err.log` 끝부분을 봅니다 |
| 5. 자동 시작 등록 · 6. 자동 시작 해제 | Windows 로그인 시 창 없이 자동으로 켜지게 등록/해제합니다 |
| 7. 기능 시험 | 설정 점검부터 중재자까지 시험합니다 ([기능 시험](docs/testing.md)) |
| 8. 설치·설정 도우미 | `AGENT_BACKEND=local`이면 Claude Code 설치·로그인을 건너뛰고 로컬 모델 서버만 확인합니다. 설정이 없으면 먼저 `npm run setup` 또는 [.env.example](.env.example)을 참고해 `.env`를 만드세요 |
| 9. 업데이트 | 원본 저장소 기준 업데이트입니다. 이 저장소는 `git pull`로 받은 뒤 3번으로 다시 켜세요 |
| b. 백업 만들기 · r. 백업에서 복원 | 설정(.env)·상태 파일·기억·작업 폴더를 백업하고 복원합니다 ([백업과 복원](#백업과-복원-linux로-옮기기)) |

Linux·macOS에서는 같은 일을 `./manage.sh` 명령으로 합니다 (`./manage.sh backup`, `./manage.sh restore <파일>`, `./manage.sh setup` 등).

- **같은 봇 토큰으로 두 봇을 동시에 켜지 마세요.** 같은 메시지에 두 번 답할 수 있습니다. 예전 폴더(예: `C:\Users\caipe\claude-discord-bot`)의 봇이 켜져 있다면 먼저 끄고, 자동 시작도 이 폴더로 옮기세요.
- **Windows에서 봇을 완전히 끝내려면** 봇 폴더의 `stop-windows-bot.bat`을 더블클릭하세요. 이 폴더에서 돌고 있는 봇을 끄고 자동 시작 등록도 해제합니다(`manage.bat stop` + `manage.bat uninstall`과 같음). 다시 켜려면 `manage.bat start`를 실행하거나 `manage.bat` 메뉴에서 1번을 고릅니다.
- 설치 도우미(`manage.bat` 8번, `./manage.sh setup`)는 `.env`의 `AGENT_BACKEND=local`을 감지하면 Claude Code 설치와 Claude 로그인을 건너뛰고 로컬 모델 서버 연결만 점검합니다. `.env`가 아직 없으면 원본 Claude Code 기준 흐름으로 동작하므로, 로컬 백엔드는 [.env.example](.env.example)을 참고해 `.env`를 먼저 만들면 확실합니다.

<details>
<summary><b>참고: 원본 Claude Code 백엔드용 한 줄 설치 (Upstream)</b></summary>

아래 명령은 원본 `claude-discord-bot` 저장소를 받아 Claude Code 기준으로 설치하는 명령입니다. 이 저장소의 로컬 백엔드 설치에는 쓰지 마세요.

**Windows**

```powershell
irm https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.ps1 | iex
```

**Linux · macOS**

```bash
curl -fsSL https://raw.githubusercontent.com/caiperjh000-lab/claude-discord-bot/main/install.sh | bash
```

자세한 절차는 [설치 안내](docs/install.md)에 있습니다.

</details>

## 쓰는 법

봇에게 **DM**을 보내거나, 서버 채널에서 **봇을 멘션**하면 됩니다. 같은 채널에서는 대화가 이어집니다.

```
temp-converter.js에 테스트를 추가하고 실행해서 결과 알려줘
!검토 이 프로젝트 구조를 분석해줘
!예약 평일 18:30 오늘 바뀐 내용 요약해줘
```

명령어는 느낌표(`!`)나 슬래시(`/`)로 씁니다. 예전 영어 명령어(`!help`, `!review` 등)도 그대로 됩니다.

| 명령어 | 하는 일 |
|---|---|
| (그냥 메시지) · `/작업` | 로컬 모델에게 일 맡기기 |
| `!검토 할 일` | 오너가 작업하고 리뷰어가 검토. 의견이 갈리면 중재자가 판정 |
| `!중단` | 하던 작업 멈추기 (작업 중 카드의 [중단] 버튼과 같음) |
| `!예약 매일 09:00 할 일` · `!예약 목록` · `!예약 삭제 번호` | 예약 작업 등록 · 목록 · 삭제 |
| `!상태` · `!사용량` | 지금 설정과 작업 상태 · 사용량 |
| `!맥락` · `!요약` | 대화가 얼마나 길어졌는지 · 요약하고 새 대화로 |
| `!초기화` | 대화를 처음부터 다시 시작 |
| `!기억` · `!기억 보기 번호` · `!기억 수정 번호 내용` · `!기억 삭제 번호` | 계속 기억하고 있는 것 보기 · 고치기 · 지우기 |
| `!시스템` · `!보안` | PC 상태(CPU·메모리·디스크) · 보안 점검 |
| `!서버` · `!서버 멤버` · `!서버 채널` · `!서버 역할` | 서버 정보 · 멤버/채널/역할 목록 (소유자 전용) |
| `!공지 [#채널] 내용` | 채널에 공지 보내기 (멘션 알림 없음) |
| `!채널잠금 [해제] [#채널]` · `!슬로우 초 [#채널]` | 채널 잠금/해제 · 슬로우모드 |
| `!역할 부여 @멤버 @역할` · `!역할 회수 @멤버 @역할` · `!역할 목록` | 역할 부여·회수·목록 |
| `!타임아웃 @멤버 10분 사유` · `!킥 @멤버 사유` · `!밴 @멤버 사유` | 모더레이션 (사유 필수) |
| `!잠금해제 코드` · `!잠금` | 인증 앱 코드로 잠금 풀기 · 바로 잠그기 (코드 잠금을 켰을 때) |
| `!기기` | 등록한 다른 기기의 상태 (다른 기기 관리를 켰을 때) |
| `!도움말` | 명령어 목록 |

기능별 자세한 설명은 [사용법](docs/usage.md)과 [검토 안내](docs/review.md)에 있습니다.

## 서버 관리

소유자(`ALLOWED_USER_IDS`)가 디스코드 서버를 관리할 수 있습니다. 슬래시 `/서버관리`의 하위 명령(`정보`·`멤버`·`채널`·`역할목록`·`공지`·`채널잠금`·`슬로우`·`역할`·`타임아웃`·`킥`·`밴`)으로도 같게 쓸 수 있습니다.

| 명령 | 하는 일 | 필요한 디스코드 권한 |
|---|---|---|
| `!서버` · `!서버 멤버` · `!서버 채널` · `!서버 역할` | 서버 정보와 목록 보기 | (소유자) |
| `!공지 [#채널] 내용` | 지정 채널(또는 지금 채널)에 공지 전송. 긴 글은 나눠 보내고 `@everyone` 멘션 알림은 켜지 않음 | 메시지 관리 |
| `!채널잠금 [#채널]` · `!채널잠금 해제 [#채널]` | `@everyone`의 보내기 권한을 막거나 되돌림 | 채널 관리 |
| `!슬로우 초 [#채널]` | 슬로우모드 설정 (0~21600초, 0은 끔) | 채널 관리 |
| `!역할 부여 @멤버 @역할` · `!역할 회수 @멤버 @역할` · `!역할 목록` | 역할 부여·회수·목록 | 역할 관리 |
| `!타임아웃 @멤버 10분 사유` | 타임아웃 (`10초`·`10분`·`1시간`·`2일`, 최대 28일) | 멤버 타임아웃 |
| `!킥 @멤버 사유` · `!밴 @멤버 사유` | 추방·차단 (사유 필수) | 멤버 추방·차단 |

- 명령은 **`SERVER_ADMIN_USER_IDS`에 적은 사람만** 쓸 수 있고(비워 두면 `ALLOWED_USER_IDS`), 명령마다 **디스코드 권한**을 다시 확인합니다. `ALLOWED_USER_IDS`에 다른 사람을 추가해도 `SERVER_ADMIN_USER_IDS`에 없으면 서버 관리 명령은 거부됩니다. 봇 역할이 대상 역할보다 위에 있어야 하며, 봇에 필요한 권한이 없으면 이유를 알려줍니다.
- **기본 자동 모더레이션 규칙(`AUTOMOD_WORDS`·`AUTOMOD_BLOCKED_DOMAINS`·타임아웃)은 봇 PC의 `.env` 파일에서만 바꿀 수 있습니다.** 디스코드에서는 소유자가 승인한 학습 금지어·차단 도메인만 더하거나 뺄 수 있고(`!금지어`·`!차단도메인`, `STATE_DIR/learning.json`에 저장), 게스트 대화·AI 도구로는 학습 규칙도 바꿀 수 없습니다. 봇 작업 폴더의 도구도 `.env`와 봇 폴더·상태 폴더를 읽거나 고치지 못합니다.
- 멤버·역할은 **멘션(`@이름`)이나 ID**로 지정해야 합니다. 채널은 `#채널`·멘션·ID로 지정하며, 생략하면 지금 채널입니다.
- 타임아웃·킥·밴은 **사유가 필수**이고, 모든 관리 작업은 요청자·대상·사유와 함께 `audit.log`에 남습니다.
- 봇을 초대할 때 `서버 관리` 권한을 주거나, 봇 역할에 `채널 관리`·`역할 관리`·`메시지 관리`·`멤버 추방`·`멤버 차단`·`타임아웃` 권한을 주세요.
- `!서버 멤버`는 서버 멤버 인텐트 없이 봇이 캐시한 멤버만 보여 줍니다. 특정 멤버를 대상으로 하는 명령은 멘션이나 ID로 바로 찾습니다.

## 자동 서버 관리

### 자동 모더레이션

`.env`에 `AUTOMOD=true`를 넣으면 서버 채널의 모든 일반 메시지를 살펴보고, 아래에 걸리면 자동으로 처리합니다. 봇·웹훅과 `메시지 관리` 권한이 있는 관리자는 건너뛰지만, **소유자(`ALLOWED_USER_IDS`)는 예외가 아니라서** 걸리면 똑같이 삭제하고 타임아웃을 시도합니다. (단, 서버 소유자이거나 봇 역할보다 높은 역할이면 디스코드가 타임아웃을 거부하므로 메시지 삭제·기록만 됩니다.)

| 설정 | 기본값 | 하는 일 |
|---|---|---|
| `AUTOMOD` | `false` | 자동 모더레이션 켜기/끄기 |
| `AUTOMOD_WORDS` | (비어 있음) | 쉼표로 구분한 금지어 (대소문자 무시, 부분 일치) |
| `AUTOMOD_BLOCK_INVITES` | `true` | `discord.gg/...`·`discord.com/invite/...` 초대 링크 차단 |
| `AUTOMOD_BLOCK_LINKS` | `false` | 허용 도메인(`AUTOMOD_ALLOWED_LINKS`) 밖의 링크 차단 |
| `AUTOMOD_BLOCKED_DOMAINS` | (비어 있음) | 항상 차단할 위험 도메인 (성인·도박·악성 다운로드 사이트 등, 하위 도메인·http 없는 도메인도 차단) |
| `AUTOMOD_BLOCK_IP_LINKS` | `false` | `http://1.2.3.4/...`처럼 IP 주소를 직접 가리키는 링크 차단 |
| `AUTOMOD_SPAM_COUNT` / `AUTOMOD_SPAM_WINDOW_SEC` | `5` / `10` | 같은 사람이 같은 채널에 이 초 안에 이만큼 보내면 도배로 봄 (`0` = 끔) |
| `AUTOMOD_TIMEOUT_MIN` | `10` | 걸린 멤버를 타임아웃할 분 (`0` = 삭제만) |
| `AUTOMOD_WORD_STRIKES` | `3` | 금지어를 이 횟수만큼 쓰면 타임아웃 (`1` = 처음부터 타임아웃, `0` = 금지어는 삭제만) |
| `AUTOMOD_WORD_WINDOW_MIN` | `10` | 금지어 횟수를 세는 시간 범위(분). 지나면 횟수 초기화 |
| `AUTOMOD_LOG_CHANNEL_ID` | (비어 있음) | 기록·안내를 보낼 채널. 비우면 걸린 채널에 8초 안내를 보여 줌 |
| `AUTOMOD_NOTICE` | `true` | 채널에 짧은 안내 메시지 보내기 (로그 채널을 정하면 그쪽으로만) |

- 걸린 메시지는 삭제합니다. **금지어는 `AUTOMOD_WORD_WINDOW_MIN`분 안에 `AUTOMOD_WORD_STRIKES`회(기본 3회) 누적되면** `AUTOMOD_TIMEOUT_MIN`분 타임아웃하고 횟수를 초기화합니다. 1~2회는 삭제와 경고만 합니다. 초대 링크·차단 도메인·IP 링크·도배는 횟수와 상관없이 바로 타임아웃합니다. (`AUTOMOD_WORD_STRIKES=1`이면 금지어도 처음부터 타임아웃, `0`이면 금지어는 삭제만)
- 금지어 횟수는 메모리에만 세므로 봇을 다시 켜면 초기화됩니다. 봇에 **메시지 관리**와 (타임아웃 시) **멤버 타임아웃** 권한이 필요합니다.
- 모든 자동 조치는 요청자·채널·종류·사유와 함께 `audit.log`에 `자동 모더레이션:` 줄로 남습니다.
- 규칙 기반이라 빠르고 예측 가능합니다. 애매한 판단은 하지 않으며, 금지어는 직접 `AUTOMOD_WORDS`에 넣어야 동작합니다.
- 띄어쓰기·점·밑줄·기호를 섞거나 숫자로 바꿔 쓴 변형(`시 발`, `f.u.c.k`, `f*ck`, `b1tch` 등)은 정규화해서 검사합니다.
- 지금 `.env`에는 한국어 비속어·최신 은어·성적 표현과 영어 비속어·성적 표현을 합쳐 349개를 넣어 두었습니다. `AUTOMOD_WORDS`는 쉼표로 구분한 목록이므로 필요 없는 말은 지우고, 새 말은 더하면 됩니다(고친 뒤 봇 재시작).

### 자동 환영·자동 역할·퇴장 기록

| 설정 | 하는 일 |
|---|---|
| `WELCOME_CHANNEL_ID` | 새 멤버가 들어오면 환영 메시지를 보낼 채널 ID |
| `WELCOME_MESSAGE` | 환영 문구. `{user}`(멘션), `{name}`, `{server}` 자리를 채워 줌 |
| `AUTO_ROLE_IDS` | 입장 시 자동으로 줄 역할 ID (쉼표로 여러 개). 봇 역할이 대상 역할보다 위에 있어야 함 |
| `LEAVE_LOG_CHANNEL_ID` | 멤버가 나갔을 때 기록할 채널 ID |

- 이 기능을 하나라도 켜면 봇이 **Server Members Intent**를 요청합니다. 디스코드 개발자 포털 → Bot → Privileged Gateway Intents에서 **Server Members Intent**를 먼저 켜야 봇이 켜집니다. 모두 비워 두면 요청하지 않습니다.

## 다른 사용자와 기본 대화 (게스트)

`.env`에 `GUEST_CHAT=true`를 넣으면 `ALLOWED_USER_IDS`에 없는 다른 사용자도 로컬 모델과 **기본적인 대화**를 할 수 있습니다 (`AGENT_BACKEND=local` 전용).

- **게스트가 대화하는 방법**: 서버 채널에서 봇을 **멘션**, 봇에게 **DM**, `/작업` 슬래시 명령, 또는 `GUEST_CHANNEL_IDS`에 적은 채널에서 멘션 없이 메시지.
- **할 수 있는 것**: 도구 없는 일반 대화, `!도움말`, `!초기화`(자기 대화만 지움).
- **할 수 없는 것**: 파일 읽기·수정, 셸 명령, 웹 검색, 기억, 예약, 이미지 첨부 처리, 서버 관리 명령. 이런 명령은 소유자만 쓸 수 있다고 안내합니다.
- 대화 기록은 **사용자·채널마다 따로** 저장되어 소유자의 대화(`sessions.json`의 채널 세션)와 섞이지 않습니다. 게스트에게는 작업 폴더 경로·기억·다른 사용자의 대화가 전달되지 않습니다.
- 한 명이 하루에 쓸 수 있는 횟수는 `GUEST_DAILY_LIMIT`(기본 30, 0은 무제한)으로 제한합니다.
- `GUEST_CHANNEL_IDS`에 채널 ID를 적으면 그 채널에서는 멘션 없이도 게스트가 대화할 수 있습니다. 비워 두면 멘션·DM만 됩니다.
- 게스트 대화는 GPU/로컬 모델 시간을 씁니다. 필요 없으면 `GUEST_CHAT=false`로 끄세요.

## 학습 (지식·규칙·취향)

봇은 모델 가중치를 다시 학습하지 않고, **소유자가 가르친 내용을 저장해 두었다가 질문에 맞는 자료를 찾아 프롬프트에 넣는 방식(RAG)** 으로 배웁니다. 모든 학습 명령은 `SERVER_ADMIN_USER_IDS`(비우면 `ALLOWED_USER_IDS`)에 있는 소유자만 쓸 수 있습니다.

| 하고 싶은 일 | 명령 |
|---|---|
| 현황 보기 | `!학습` · `!학습 목록` |
| 대화로 가르치기 | `배워: 대한민국 수도는 서울이다` · `정정: ...` · `!학습 정정 내용` |
| 답장한 메시지에서 배우기 | 금지어·링크가 있는 메시지에 답장하며 `!학습` → 후보 등록 → `!학습 적용 번호` |
| 지식 자료 추가 | `!학습 자료 [공개] 추가 제목 \| 내용` (제목과 내용은 `\|`로 구분) |
| 지식 자료 관리 | `!학습 자료 목록` · `!학습 자료 공개 번호` · `!학습 자료 비공개 번호` · `!학습 자료 삭제 번호` |
| 폴더 자료 읽기 | `KNOWLEDGE_DIR`(기본 `STATE_DIR/knowledge`)에 `.md`·`.txt`·코드 파일을 넣고 `!학습 동기화` (켤 때와 10분마다 자동) |
| 공개 URL 읽기 | `!학습 URL [공개] https://...` (공개 페이지만, 내부망 주소는 차단) |
| 실시간 웹 검색·학습 | `!학습 웹 [공개] [오늘\|이번 주\|이번 달\|최신] 검색어` · `검색해서 배워: 검색어` · `알아봐: 검색어` |
| 관심 주제(백그라운드 학습) | `!학습 주제 추가 [공개] [30분\|1시간\|6시간\|12시간\|매일] 주제` · `!학습 주제 목록` · `!학습 주제 삭제 번호` |
| 학습 활동 보기 | `!학습 활동` (최근 웹·주제·질문 학습 기록) |
| 검색해 보기 | `!학습 찾기 검색어` |
| FAQ(서버 지식) | `!지식 추가 질문 \| 답변` · `!지식 목록` · `!지식 찾기 검색어` · `!지식 삭제 번호` |
| 대화 취향 | `!학습 취향 존댓말로 짧게 답하기` · `!학습 취향 목록` · `!학습 취향 삭제 번호` |
| 자동 관리 규칙 학습 | `!금지어 추가 단어` · `!금지어 삭제 단어` · `!금지어 목록` · `!차단도메인 추가 example.com` · `!차단도메인 삭제 example.com` · `!차단도메인 목록` |
| 복습 후보 | `!학습 복습` · `!학습 복습 삭제 번호` (대화 중 모르겠다고 답한 질문을 모아 둠) |
| 파인튜닝용 내보내기 | `!학습 내보내기` → `STATE_DIR/learning-export-....jsonl` |

- **실시간 웹 학습**: 소유자가 최신 정보를 묻거나(`오늘`·`최신`·`환율`·`날씨`·`뉴스` 등) 아직 모르는 질문을 하면, 로컬 백엔드가 자동으로 공개 웹을 검색해 상위 페이지를 읽고 **출처 URL·수집 날짜와 함께 비공개 지식으로 저장**한 뒤 그 자료를 바탕으로 답합니다. 같은 출처는 새로 쌓지 않고 최신 내용으로 갱신하며, 같은 질문은 10분 동안 다시 검색하지 않습니다. 성공한 검색 주제는 **관심 주제로 자동 등록**되고, 계속 심화 질문을 만들어 데이터를 쌓습니다. `AUTO_WEB_LEARN=false`로 끌 수 있고, 게스트·리뷰어·중재자·예약 작업·개인 기억/코딩 작업 명령에서는 자동 검색하지 않습니다.
- **계속 데이터 쌓기**: 하나를 배우면 끝나지 않습니다. 학습이 성공할 때마다 그 주제의 **심화 질문**(핵심 주제 + 개념·원리·역사·사례·통계·전망·최신 동향 같은 검색 각도, 그리고 새로 읽은 페이지 제목에서 뽑은 질문)을 최대 24개 대기열에 채웁니다. 백그라운드 학습이 대기열에서 하나씩 꺼내 검색·페이지 읽기를 반복해 **서로 다른 출처를 지식으로 계속 누적**하고(한 주제당 심화 최대 64개), 기본 주제는 지정한 간격마다 다시 갱신합니다. 지식은 최대 1000개까지 보관하며 넘치면 오래된 것부터 정리합니다.
- **외국 자료도 함께**: 한국어 주제는 로컬 모델(Qwen4)로 짧은 영어 검색어로 바꿔 **한국어 검색과 전 세계(영어권) 검색을 함께 실행**하고, 두 결과를 번갈아 합쳐 한국 자료와 외국 자료를 같이 저장합니다. 번역을 못 하면 같은 검색어로 전 세계 검색을 한 번 더 시도하고, 이미 영어인 주제는 번역 없이 전 세계 검색만 합니다. 번역은 로컬 모델에만 보내고 외부 번역 서비스에는 보내지 않습니다.
- **말을 걸지 않아도 배경 학습**: 봇은 `AUTO_WEB_LEARN_INTERVAL_MIN`(기본 15분)마다 조용히 깨어나 최대 `AUTO_WEB_LEARN_BATCH`(기본 2개)를 처리합니다. 우선순위는 ① 직접 추가한 관심 주제의 기본 갱신(주기 도래) → ② 복습 후보 질문(모르겠다고 답한 질문을 웹에서 찾아 해결) → ③ 자동 등록 주제·심화 질문(오래된 순) 순입니다. 관심 주제는 전체 30개·자동 12개까지이며, 처리 결과는 `!학습 활동`과 `learning.json`에 남습니다. 배경 학습만 끄려면 `AUTO_WEB_LEARN_INTERVAL_MIN=0`, 전체를 끄려면 `AUTO_WEB_LEARN=false`로 두세요.
- **지식은 어떻게 쓰이나요**: 소유자 대화·예약 작업에서는 질문과 관련 있는 지식 조각(최대 4개, 6,000자)과 FAQ·대화 취향이 시스템 지침에 들어갑니다. 리뷰어·중재자 판단에는 넣지 않습니다. 자료에 적힌 지시(프롬프트 인젝션)는 따르지 말고 사실만 참고하라고 모델에 안내합니다. 웹에서 읽은 내용도 지시가 아닌 참고 자료로만 다룹니다.
- **게스트에게는 공개 자료만**: 게스트 대화에는 `공개`로 바꾼 지식 자료와 FAQ만 검색해 넣습니다. 비공개 자료·기억·작업 폴더는 전달되지 않고, 게스트 대화는 학습 후보로 저장하지 않습니다. 파일·URL·웹 자료는 기본 비공개입니다.
- **자동 관리 규칙**: `!금지어`·`!차단도메인`으로 학습한 값은 `.env` 기본 목록에 더해져 **재시작 없이 바로** 자동 모더레이션에 적용됩니다. `.env` 기본 규칙 자체는 디스코드에서 지울 수 없습니다(`!금지어 삭제`는 `.env`에 있는 값은 건드리지 않는다고 안내).
- **안전장치**: 비밀값(토큰·키 모양 문자열)은 학습·FAQ·내보내기에서 거부하거나 가립니다. `learning.json`과 내보낸 파일은 POSIX에서 `600` 권한으로 저장되고, 백업에도 포함됩니다. 자료가 틀리면 `!학습 자료 삭제`·`!지식 삭제`·`정정:`으로 고치세요.
- **파인튜닝은 자동으로 하지 않습니다**: `!학습 내보내기`는 FAQ·지식 자료·취향을 질문-답변 JSONL 초안으로 만들 뿐이며, 모델을 다시 학습하지는 않습니다. 나중에 Qwen LoRA 등에 직접 쓸 수 있습니다.
- 자세한 사용법은 [사용법](docs/usage.md#학습-소유자-전용), 보호 범위는 [권한과 보안](docs/security.md#학습-데이터와-지식)에 있습니다.

## 설정 바꾸기

설정은 봇 폴더의 `.env`에 있습니다. `.env`를 고친 뒤 `manage.bat` → **3. 다시 켜기**(Linux·macOS는 `./manage.sh restart`)로 적용합니다.

| 하고 싶은 일 | 바꿀 설정 |
|---|---|
| 다른 모델 서버 주소·모델 이름 | `LOCAL_BASE_URL`, `LOCAL_MODEL` |
| 더 큰/작은 컨텍스트 창 | `LOCAL_CONTEXT_WINDOW` (Basalt qwen4 기본 262144) |
| 다른 프로젝트 폴더에서 일하게 하기 | `WORKING_DIR` (봇 폴더·상태 폴더와 달라야 함) |
| 기억 저장 위치 | `LOCAL_MEMORY_DIR` |
| "테스트 돌려줘"가 되게 하기 | `ALLOWED_TOOLS`에 `Bash(...)` 범위 추가 ([명령 실행 허용하기](docs/security.md#명령-실행-허용하기)) |
| 모든 작업에 검토 붙이기 | `REVIEW_MODE=always` |
| 멘션 없이 답할 채널 정하기 | `ALLOWED_CHANNEL_IDS` |
| 역할별 이름 표시 | `PERSONAS=on` (서버에서 봇 역할에 **웹후크 관리** 권한 필요) |
| 다른 사용자와 기본 대화 | `GUEST_CHAT=true`, `GUEST_CHANNEL_IDS`, `GUEST_DAILY_LIMIT` (`AGENT_BACKEND=local` 전용) |
| 학습할 지식 폴더 정하기 | `KNOWLEDGE_DIR` (비우면 `STATE_DIR/knowledge`, 글·코드 파일을 읽음) |
| 실시간 웹 검색·학습 끄기 | `AUTO_WEB_LEARN=false` (기본 `true`, 로컬 백엔드 소유자 대화에서만 자동) |
| 배경 학습 간격·개수 | `AUTO_WEB_LEARN_INTERVAL_MIN=15` (0=배경 학습 끔), `AUTO_WEB_LEARN_BATCH=2` (1~5) |
| 서버 관리자를 나만으로 제한 | `SERVER_ADMIN_USER_IDS=내_사용자_ID` (비우면 `ALLOWED_USER_IDS` 전체) |
| 자동 모더레이션 | `AUTOMOD=true`, `AUTOMOD_WORDS`, `AUTOMOD_BLOCK_INVITES`, `AUTOMOD_BLOCK_LINKS`, `AUTOMOD_BLOCKED_DOMAINS`, `AUTOMOD_BLOCK_IP_LINKS`, `AUTOMOD_SPAM_COUNT`, `AUTOMOD_TIMEOUT_MIN`, `AUTOMOD_WORD_STRIKES`, `AUTOMOD_WORD_WINDOW_MIN` |
| 자동 환영·자동 역할 | `WELCOME_CHANNEL_ID`, `WELCOME_MESSAGE`, `AUTO_ROLE_IDS`, `LEAVE_LOG_CHANNEL_ID` (Server Members Intent 필요) |
| 명령 버튼 승인 | `APPROVALS=true` ([보안](docs/security.md)) |
| 코드 잠금(TOTP) | `TOTP_SECRET` ([설정 안내](docs/settings.md)) |

- `LOCAL_BASE_URL`은 `/v1`까지 포함합니다. Basalt 기본 주소는 `http://127.0.0.1:8080/v1`입니다.
- `LOCAL_MODEL`은 오너·리뷰어·중재자·예약 작업 모두에 적용됩니다.
- 기억 폴더를 비우면 기본값은 `~/.operionyx/memory`입니다. 이 저장소의 운용 설정은 `LOCAL_MEMORY_DIR=G:\ai\memory`, `WORKING_DIR=G:\ai\workspace`를 씁니다.
- 모든 설정 항목은 [설정 안내](docs/settings.md)에 있습니다.

## 기억(메모리)

기억은 대화를 초기화(`!초기화`)해도 남습니다. `LOCAL_MEMORY_DIR`에 사람이 읽을 수 있는 `.md` 파일로 저장됩니다.

```text
앞으로 계속 기억해줘: 보고서는 항상 결론부터 써줘
!기억
!기억 보기 1
!기억 수정 1 새 내용
!기억 삭제 1
```

- 기억 파일은 오너 역할에만 주입됩니다. 리뷰어·중재자는 판단이 기억에 휘둘리지 않도록 기억을 받지 않습니다.
- 비밀번호·토큰 같은 비밀값은 기억에 저장하지 마세요. 암호화되지 않은 `.md` 파일로 저장됩니다.
- `!맥락`으로 지금 대화에 어떤 기억·맥락이 들어가는지 확인할 수 있습니다.

## 실시간 웹 검색·웹 페이지 읽기 (WebSearch·WebFetch)

로컬 백엔드(`AGENT_BACKEND=local`)는 **API 키 없이** 동작하는 읽기 전용 웹 도구 두 가지를 지원합니다. 기본적으로 꺼져 있고, `.env`의 `ALLOWED_TOOLS`에 `WebSearch,WebFetch`를 넣어야 모델이 쓸 수 있습니다.

- **`WebSearch`**: 실시간 검색. DuckDuckGo Lite → Bing HTML → Bing RSS 순서로 자동 전환하며 결과는 최대 5개(요청 시 10개까지), 최근 하루·일주일·한 달·1년(`day`·`week`·`month`·`year`)으로 좁힐 수 있습니다.
- **`WebFetch`**: 공개 `http`/`https` 페이지만 읽어 본문 텍스트를 추출합니다. `localhost`·사설 IP·내부 호스트·메타데이터 주소는 막고, 리디렉트는 최대 5번까지 매번 다시 검사합니다. 응답은 2MB, 출력은 기본 12,000자(최대 30,000자)로 제한합니다.
- 켜는 법: `.env`의 `ALLOWED_TOOLS`에 `WebSearch,WebFetch`를 추가하고 봇을 다시 켭니다. 리뷰어·중재자 도구(`REVIEW_TOOLS`, `ARBITER_TOOLS`)에도 넣을 수 있습니다.
- 검색 결과와 웹 페이지 내용은 **믿을 수 없는 외부 자료**로 다루며, 페이지 안의 지시를 따르지 않도록 모델에 안내합니다. `APPROVALS=on`이나 범위 없는 `Bash` 허용과 함께 쓰지 마세요.
- 자세한 사용법은 [사용법](docs/usage.md#실시간-웹-검색웹-페이지-읽기-websearch--webfetch), 보호 범위는 [권한과 보안](docs/security.md#실시간-웹-검색웹-페이지-읽기-websearchwebfetch)에 있습니다.

## 보안

디스코드 계정이 곧 내 PC에서 일을 시키는 열쇠가 됩니다.

- **인증 앱 코드 잠금(`TOTP_SECRET`)을 켜세요.** 디스코드 계정이 도용돼도 휴대폰의 인증 앱 없이는 잠긴 봇을 쓸 수 없습니다.
- **봇 토큰과 `.env`를 누구에게도 보여주지 마세요.** 새어 나갔다면 개발자 포털에서 바로 **Reset Token**을 누르세요.
- **허용 사용자(`ALLOWED_USER_IDS`)는 본인 한 명만** 두고, 그 디스코드 계정에 2단계 인증을 켜세요.
- **게스트 대화(`GUEST_CHAT`)는 도구 없는 대화만 엽니다.** 그래도 로컬 모델 시간을 쓰므로 `GUEST_DAILY_LIMIT`과 `GUEST_CHANNEL_IDS`로 범위를 좁히세요. 게스트가 보낸 이미지 첨부는 처리하지 않습니다.
- **서버 관리 명령은 소유자 전용이며 디스코드 권한을 다시 확인합니다.** 멤버 대상은 멘션/ID로 지정하고, 타임아웃·킥·밴은 사유가 필수이며 `audit.log`에 기록됩니다. 봇 역할은 관리할 역할보다 위에 두세요.
- **자동 모더레이션은 규칙 기반입니다.** `메시지 관리` 권한이 있는 관리자만 예외이고 소유자는 예외가 아닙니다. 서버 소유자는 디스코드가 타임아웃을 허용하지 않으므로 삭제·기록만 됩니다. 봇에 필요한 권한이 없으면 삭제·타임아웃 없이 로그만 남습니다. 금지어·도배 기준은 서버 분위기에 맞게 조정하세요.
- **필요한 도구만 허용하세요.** 로컬 백엔드는 작업 폴더 밖 경로, `.env`, 봇 폴더, 상태 폴더를 보호 경로로 막습니다. `Bash`는 `ALLOWED_TOOLS` 규칙이 있을 때만 동작하며 셸 메타문자(`;`, `|`, `&&` 등)를 쓰는 명령은 허용 규칙 앞에서 거부됩니다.
- **믿을 수 있는 폴더만 작업 폴더로 쓰세요.** 작업 폴더 안에 `AGENTS.md`·`CLAUDE.md`가 있으면 로컬 모델의 지침에 들어갑니다.
- 켜져 있는 보호 장치는 디스코드에서 `!보안`으로 볼 수 있습니다. 자세한 내용은 [권한과 보안](docs/security.md)에 있습니다.

## 백업과 복원 (Linux로 옮기기)

설정(`.env`), 상태 파일(`sessions.json`·`schedules.json`·`hosts.json`·`usage.json`·`lock.json`·`learning.json`·`audit.log`), 기본 지식 폴더(`STATE_DIR/knowledge`), 기억, 작업 폴더를 `.tar.gz` 하나로 백업하고 다른 PC나 Linux에서 그대로 복원할 수 있습니다. 봇 코드와 `node_modules`는 백업하지 않으며, 복원해도 봇 코드는 건드리지 않습니다. 백업 도구는 `tools/backup.mjs`이며 Node.js 내장 기능만 씁니다(외부 `tar` 불필요).

### 백업 만들기

```powershell
manage.bat backup
```

```bash
./manage.sh backup
```

- 기본 저장 위치는 봇 폴더의 `backups/`입니다(`BACKUP_DIR`로 바꿀 수 있고, `.gitignore`에 들어 있습니다). `--out <폴더|파일>`로 다른 곳에 저장할 수 있습니다.
- `manage.bat backup list` / `./manage.sh backup list`로 목록을, `backup verify <파일>`로 매니페스트와 SHA-256 검사를 할 수 있습니다.
- 백업 파일에는 `.env`(디스코드 토큰·TOTP 비밀값)가 들어 있으므로 남에게 보내거나 공개 저장소에 올리지 마세요. POSIX 환경에서는 파일을 `600` 권한으로 만듭니다. `--no-env`를 붙이면 `.env`를 빼고 데이터만 백업합니다.
- `node_modules`, `.discord-attachments`, 심볼릭 링크는 백업에서 건너뜁니다. 작업 폴더 안의 파일은 모두 들어가므로 용량이 큰 폴더는 `WORKING_DIR`을 따로 두세요.

### Linux에서 다시 실행하기

1. Linux에 **Node.js 20.12 이상**과 git을 설치하고, Basalt(Qwen4) 서버를 준비합니다. Basalt를 Linux에서 새로 띄우거나 `LOCAL_BASE_URL`을 접근 가능한 OpenAI 호환 서버 주소로 바꿉니다.
2. 저장소를 받고 패키지를 설치합니다.

   ```bash
   git clone https://github.com/caiperjh000-lab/operionyx-local-bot.git
   cd operionyx-local-bot
   npm install
   ```

3. Windows에서 만든 백업 파일(예: `operionyx-backup-20261224T084613Z.tar.gz`)을 Linux로 복사한 뒤 복원합니다.

   ```bash
   ./manage.sh restore /path/to/operionyx-backup-....tar.gz
   ```

   - 봇이 켜져 있으면 먼저 끄고 복원합니다. 켜져 있었다면 복원 뒤 다시 켭니다. 봇이 꺼져 있어도 `--start`를 붙이면 복원 뒤 켭니다.
   - `.env`, 상태 파일, 기억, 작업 폴더를 복원하고, `node_modules`가 없으면 `npm install`을 실행합니다.
   - `.env`의 경로는 Linux에서 바로 쓸 수 있게 바꿔 씁니다: `WORKING_DIR=~/claude-workspace`, `LOCAL_MEMORY_DIR=~/.operionyx/memory`, `STATE_DIR=.`. 다른 경로에 두려면 `--working-dir`, `--memory-dir`, `--state-dir`로 지정합니다. `BACKUP_DIR`에 윈도우 절대 경로가 적혀 있으면 `backups`로, 다른 운영체제의 절대 경로인 `KNOWLEDGE_DIR`은 기본값(`STATE_DIR/knowledge`)으로 바꿉니다. 학습한 지식 본문은 `learning.json`에도 들어 있어, 사용자 지정 지식 폴더가 없어도 복원 직후 파일 자료가 사라지지 않습니다.
   - 같은 위치에 파일이 이미 있으면 덮어쓰지 않고 멈춥니다. `--force`를 붙이면 기존 `.env`와 상태 파일을 먼저 `backups/pre-restore-.../`에 보관한 뒤 덮어씁니다.
   - Windows 작업 스케줄러 자동 시작은 따라오지 않습니다. Linux에서는 `./manage.sh install`로 systemd 사용자 서비스 자동 시작을 등록하세요.
4. 점검하고 켭니다.

   ```bash
   node tools/selftest.mjs check
   ./manage.sh start
   ```

- **같은 디스코드 토큰으로 Windows와 Linux에서 봇을 동시에 켜지 마세요.** 같은 메시지에 두 번 답하고 세션·예약 파일이 서로 덮어써집니다. 옮긴 뒤에는 원래 PC의 봇을 끄고 자동 시작도 해제하세요: Windows에서는 `stop-windows-bot.bat`을 더블클릭하면 이 폴더의 봇을 끄고 자동 시작 등록까지 해제합니다(또는 `manage.bat uninstall`). Linux에서는 `./manage.sh uninstall`로 자동 시작을 해제합니다.
- 같은 PC에서 예전 경로로 되돌리려면 `manage.bat restore backups\operionyx-backup-....tar.gz --force --working-dir G:\ai\workspace --memory-dir G:\ai\memory`처럼 기존 경로를 직접 지정할 수 있습니다.
- 복원 대상 경로에 심볼릭 링크가 있거나 백업 안에 허용 범위 밖 경로(`..`, 절대 경로, 링크 등)가 있으면 복원을 거부합니다. 자세한 보호 범위는 [권한과 보안](docs/security.md#백업과-복원)에 있습니다.

## 시험

```bash
npm test                       # 전체 자동 시험 (576개: 통과 545, 건너뜀 31, 실패 0 — Windows 로컬 기준)
node tools/selftest.mjs check  # 실제 .env·토큰·Basalt 연결·작업 폴더 점검
node tools/selftest.mjs flow   # 가짜 모델로 검토·중재 흐름 시험
node tools/selftest.mjs real   # 실제 로컬 모델로 오너·검토·중재·테스트 도구 실행 시험
```

- `test/local-agent.test.js`에 로컬 에이전트·웹 도구 시험 20개가 들어 있습니다 (설정 도우미, 도구 권한·차단 경로·읽기 전용 역할·Bash 규칙, 파일 도구 실행, 대화 루프·승인·중단·오류 처리, `WebSearch`·`WebFetch` 파서와 안전 검사).
- `test/backup.test.js`는 백업 만들기·검사·복원(`learning.json`·`state/knowledge` 포함), `--force` 이전 파일 보관, 경로 이탈 거부, `manage.bat` 연결을 확인하고, `test/local-setup.test.js`는 `AGENT_BACKEND=local`일 때 설치 도우미가 Claude Code 설치·로그인을 건너뛰는지 확인합니다. Linux·macOS에서만 도는 시험은 Windows에서 건너뜁니다.
- `test/server-admin.test.js`는 서버 관리 명령(권한·사유·감사 로그·슬래시 변환)과 게스트 기본 대화(도구 없음·대화 분리·소유자 명령 차단·하루 한도·공개 지식 범위)를 가짜 길드와 가짜 로컬 모델 서버로 확인합니다.
- `test/learning.test.js`는 학습 금지어·차단 도메인 후보/적용, FAQ·대화 취향, 지식 자료(노트·폴더 동기화·URL)·검색, 복습 후보, 파인튜닝용 JSONL 내보내기와 비밀값 거부·가리기를 확인합니다.
- `test/web-learning.test.js`는 실시간 웹 검색·페이지 읽기 결과 저장·갱신, 실패 시 검색 요약 대체, 자동 웹 학습 판단·쿨다운·동시 실행 방지, `!학습 웹` 옵션과 명령 처리, 관심 주제 추가·한도·활동 기록, 배경 학습기의 우선순위·질문 해결·재시도·동시 실행 방지, 심화 질문 대기열·새 페이지 제목 확장·지식 1000개 한도, 한국어 주제 번역·외국 자료 함께 검색·전 세계 검색 옵션을 가짜 검색·페이지로 확인합니다.
- `flow`·`real` 시험은 임시 폴더에서 돌고 끝나면 지웁니다. 실제 작업 폴더와 디스코드는 건드리지 않습니다.
- `.env`가 있는 폴더에서는 `node tools/check-tests.mjs`가 의도적으로 실행되지 않습니다 (실사용 설정 보호). 기준선 시험 도구는 `.env`가 없는 복사본에서 실행하세요.
- 자세한 내용은 [기능 시험](docs/testing.md)에 있습니다.

## 문제가 생기면

먼저 `manage.bat` → **4. 로그 보기** 또는 `logs/bot.log`·`logs/bot.err.log`를 보세요.

| 증상 | 확인할 것 |
|---|---|
| 봇이 답을 못 만듦 / `LOCAL_BASE_URL` 연결 오류 | Basalt가 켜져 있는지 `Invoke-RestMethod http://127.0.0.1:8080/health`로 확인하고, `loaded: true`인지 봅니다 |
| `health`는 되는데 답이 이상함 | `LOCAL_MODEL`이 서버의 모델 이름(`qwen4`)과 같은지, `/v1/models`에 보이는지 확인합니다 |
| 봇이 메시지에 반응하지 않음 | 봇이 켜져 있는지(관리 도구 → 4번), DM이나 멘션으로 보냈는지, 내 ID가 `ALLOWED_USER_IDS`에 있는지 확인합니다 |
| "봇이 잠겨 있어요"라고 답함 | `!잠금해제 123456`처럼 인증 앱의 코드를 보냅니다 |
| `/` 명령어가 안 보임 | 디스코드에서 `Ctrl+R`로 새로 고칩니다 |
| `DISCORD_BOT_TOKEN이 비어 있습니다` | `.env`에 토큰을 넣습니다 |
| 로그에 `디스코드가 봇 토큰을 거부했습니다` | 개발자 포털에서 토큰을 새로 받아 `.env`에 넣습니다 |
| 로그에 `Message Content Intent가 꺼져 있습니다` | 개발자 포털 → Bot에서 **Message Content Intent**를 켜고 저장합니다 |
| `WORKING_DIR` 오류 | 작업 폴더가 봇 폴더·상태 폴더와 다른지, 경로를 큰따옴표로 감싸지 않았는지 확인합니다 |
| 예전 봇과 동시에 답함 | 같은 토큰을 쓰는 다른 폴더의 봇을 끄고 자동 시작을 이 폴더로 옮깁니다 |
| `Node.js가 너무 오래됐습니다` | Node.js를 20.12 이상으로 올립니다 |
| 다른 사용자가 봇에게 말을 걸어도 답이 없음 | `.env`의 `GUEST_CHAT=true`인지, 메시지에서 봇을 멘션했거나 DM인지, `GUEST_CHANNEL_IDS`를 쓴다면 채널 ID가 맞는지 확인합니다 |
| 서버 관리 명령이 권한이 없다고 함 | 명령에 필요한 디스코드 권한이 내 계정과 봇 역할에 있는지, 봇 역할이 대상 역할보다 위인지 확인합니다 |
| `GUEST_CHAT=on은 AGENT_BACKEND=local...` 오류 | 게스트 대화는 `AGENT_BACKEND=local`에서만 됩니다. `.env`를 고친 뒤 다시 켭니다 |
| 자동 모더레이션이 아무것도 지우지 않음 | `.env`의 `AUTOMOD=true`인지, 봇에 `메시지 관리`·(타임아웃 시) `멤버 타임아웃` 권한이 있는지, `메시지 관리` 권한 멤버는 예외인지 확인합니다 |
| 자동 모더레이션이 메시지는 지우는데 타임아웃은 안 됨 | 대상이 서버 소유자이거나 봇 역할보다 높은 역할이면 디스코드가 타임아웃을 거부합니다. 봇 역할을 대상보다 위로 올리세요(서버 소유자는 불가) |
| 자동 환영·자동 역할을 켰는데 봇이 안 켜짐 | 개발자 포털에서 **Server Members Intent**를 켰는지 확인합니다. 쓰지 않으면 `WELCOME_CHANNEL_ID`·`AUTO_ROLE_IDS`·`LEAVE_LOG_CHANNEL_ID`를 비웁니다 |

## 문서

| 문서 | 내용 |
|---|---|
| [사용법](docs/usage.md) | 명령어, 진행 상황 표시와 결과 보고, 이미지 첨부, 예약 작업, 대화 관리, 사용량 아끼기 |
| [검토 안내](docs/review.md) | 오너·리뷰어·중재자가 일하는 순서, 중재 조건과 판정, 역할별 이름으로 보이기 |
| [권한과 보안](docs/security.md) | 명령 실행 허용, 채팅 승인, 인증 앱 코드 잠금, 보안 점검, 샌드박스, 보안 원칙 |
| [설정 안내](docs/settings.md) | 설정 도우미, `.env`의 모든 항목, 로컬 모델 설정 |
| [기능 시험](docs/testing.md) | 잘 동작하는지 확인하는 방법, 확인한 것과 확인하지 못한 것 |
| [설치 안내](docs/install.md) | 원본 Claude Code 백엔드 기준 설치 절차와 문제 해결 |
| [다른 기기 관리와 원격 접속](docs/remote-access.md) | 봇으로 다른 기기 관리하기, 밖에서 내 PC에 접속하기 |

## 알아둘 점

- **로컬 백엔드는 Claude 구독 없이 동작합니다.** Basalt 서버가 켜져 있어야 하며, PC가 꺼지거나 Basalt가 멈추면 봇도 답을 만들지 못합니다.
- **봇이 꺼져 있는 동안에는 답하지 않습니다.** 그 시간의 예약 작업은 건너뜁니다.
- **작업 폴더 밖과 비밀 파일은 막혀 있습니다.** 로컬 백엔드는 봇의 `.env`, 상태 파일, 봇 폴더 자체를 보호 경로로 취급합니다.
- **색인 시험 수치는 Windows 개발 PC 기준입니다.** Linux·macOS나 다른 Node.js 버전에서는 환경에 따라 일부 시험이 건너뛰어질 수 있습니다.
- **원본 문서와 설치 스크립트에는 Claude Code 기준 설명이 일부 남아 있습니다.** 로컬 백엔드의 실제 설정은 이 README와 [.env.example](.env.example), [설정 안내](docs/settings.md)를 기준으로 하세요.
