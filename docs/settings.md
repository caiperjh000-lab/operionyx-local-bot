# 설정

봇의 모든 설정은 봇 폴더의 **`.env` 파일** 하나에 들어 있습니다. 처음 설치할 때 설정 도우미가 만들어 주고, 나중에 언제든 바꿀 수 있습니다. **설정을 바꾼 뒤에는 봇을 다시 켜야 적용됩니다.**

- [설정을 바꾸는 방법](#설정을-바꾸는-방법)
- [설정 도우미가 묻는 것](#설정-도우미가-묻는-것)
- [직접 고치기](#직접-고치기)
- [로컬 모델(Basalt + Qwen4)로 돌리기 (AGENT_BACKEND=local)](#로컬-모델basalt--qwen4로-돌리기-agent_backendlocal)
- [자주 바꾸는 설정](#자주-바꾸는-설정)
- [설정 한눈에 보기](#설정-한눈에-보기)

## 설정을 바꾸는 방법

| 하고 싶은 일 | Windows | Linux · macOS |
|---|---|---|
| 물음에 답하며 바꾸기 (추천) | `manage.bat` 더블클릭 → **8. 설치·설정 도우미** → "설정을 바꿀까요?"에 `y` | `./manage.sh setup` → "설정을 바꿀까요?"에 `y` |
| 지금 설정을 설명과 함께 보기 (아무것도 바꾸지 않음) | 봇 폴더에서 `npm run setup -- --show` | 같음 |
| 파일을 직접 고치기 | 봇 폴더의 `.env`를 메모장으로 열기 | 편집기로 `.env` 열기 |
| 바꾼 설정 적용하기 | `manage.bat` → **3. 다시 켜기** | `./manage.sh restart` |

- 설치·설정 도우미로 바꾸면 끝에 "지금 다시 켤까요?"라고 물어보므로 따로 다시 켤 필요가 없습니다.
- 설정 도우미만 따로 실행하려면 봇 폴더에서 `npm run setup`을 치면 됩니다. 이때는 봇을 직접 다시 켜야 합니다.
- 지금 적용된 주요 설정은 디스코드에서 `!상태`로도 볼 수 있습니다.

## 설정 도우미가 묻는 것

처음 설치할 때는 **꼭 필요한 네 가지만** 묻습니다. 나머지는 기본값으로 둡니다.

```
[1/4] 봇 토큰
  디스코드 개발자 포털 → 내 앱 → Bot → Reset Token에서 복사한 값이에요.
  토큰:
  ✓ 토큰을 받았어요 (72자).
  디스코드에 토큰을 확인하고 있어요...
  ✓ 토큰이 맞아요. 봇 이름: my-bot
[2/4] 봇을 쓸 사람
  사용자 ID: 123456789012345678
[3/4] 작업 폴더
  작업 폴더 [C:\Users\me\claude-workspace]:
[4/4] 인증 앱 코드 잠금 (강력 권장)
  지금 켤까요? [Y/n]
...
저장할까요? [Y/n]
```

| 물음 | 무엇인가 |
|---|---|
| 봇 토큰 | 디스코드가 내 봇에게 준 비밀번호. 넣으면 디스코드에 물어봐서 **맞는 토큰인지, Message Content Intent가 켜져 있는지** 바로 알려줍니다 |
| 봇을 쓸 사람 | 내 디스코드 사용자 ID. 여기 적힌 사람만 봇에게 일을 시킬 수 있습니다 |
| 작업 폴더 | Claude가 파일을 읽고 고치는 폴더. 엔터만 누르면 홈 폴더의 `claude-workspace`를 쓰고, 없으면 만들어 줍니다 |
| 인증 앱 코드 잠금 | 휴대폰 인증 앱의 6자리 코드가 있어야 봇을 쓸 수 있게 하는 잠금 ([권한과 보안](security.md)) |

이미 설정이 있는 상태에서 다시 실행하면 **모든 항목**을 지금 값과 함께 묻습니다. 위 네 가지에 더해 멘션 없이 답할 채널, 작업 진행 상황 알림 간격, 검토 방식, 역할별 이름, 채팅 승인, 다른 기기 관리를 묻습니다. 바꾸고 싶은 항목만 고치고 나머지는 엔터만 누르면 됩니다.

- **토큰을 붙여넣을 때**
  - 붙여넣어도 화면에 아무것도 안 보이는 게 정상입니다. 대신 "토큰을 받았어요 (72자)"처럼 길이를 알려줍니다.
  - **한 번만** 붙여넣고 엔터를 누르세요. 두 번 붙여넣으면 토큰이 이어 붙어 틀린 값이 됩니다.
  - 붙여넣기는 `Ctrl+V`입니다. 옛날 PowerShell 창(파란 창)이나 명령 프롬프트에서 `Ctrl+V`가 안 되면 **마우스 오른쪽 클릭**이 붙여넣기입니다.
- 항목마다 **무엇인지, 어디서 구하는지, 켜면 어떤 위험이 있는지**를 먼저 설명하고 묻습니다.
- 엔터만 누르면 `[ ]` 안의 값을 그대로 씁니다. 잘못 넣으면 이유를 알려주고 다시 묻습니다.
- 마지막에 요약을 보여주고 저장할지 묻습니다. 그 전에 그만두면(`Ctrl+C`) 아무것도 바뀌지 않습니다.
- 봇이 아직 어느 서버에도 들어가 있지 않으면, 저장한 뒤에 **봇을 내 서버에 초대하는 주소**를 알려줍니다.
- 작업 폴더가 git 저장소가 아니면 저장소로 만들어 줍니다 (파일이 이미 들어 있는 폴더면 먼저 물어봅니다). 검토 기능이 바뀐 곳을 git으로 알아보기 때문입니다.
- 토큰과 잠금 비밀값은 화면에 끝 4자리만 보여주고, 이 PC의 `.env`에만 저장합니다. 이전 `.env`는 `.env.bak`으로 남깁니다 (토큰이 들어 있으니 필요 없으면 지우세요).

처음부터 모든 항목을 묻게 하려면 `npm run setup -- --full`, 다시 실행할 때도 네 가지만 묻게 하려면 `npm run setup -- --quick`을 씁니다.

## 직접 고치기

`.env`를 편집기로 열어 고쳐도 됩니다. 아래 두 값만 있으면 봇이 켜지고, 나머지는 기본값으로 둬도 됩니다. 모든 항목의 설명과 기본값은 [.env.example](../.env.example)에 있습니다.

```ini
DISCORD_BOT_TOKEN=디스코드 봇 토큰
ALLOWED_USER_IDS=내 디스코드 사용자 ID
```

- `WORKING_DIR`: 에이전트가 작업할 폴더. 기본값은 홈 폴더의 `claude-workspace`입니다. 다른 프로젝트 폴더를 쓰려면 그 경로로 바꾸세요. **git 저장소여야** 검토 기능이 제대로 동작합니다.
- 봇 폴더와 작업 폴더는 서로 다른 폴더로 두세요.
- `.env`는 어느 폴더에서 켜든 봇 폴더의 것을 읽습니다. (켠 폴더에 `.env`가 따로 있으면 그것을 먼저 씁니다. 봇 코드 하나로 봇을 여러 개 돌릴 때 쓰는 방법입니다.)
- `.env`에 윈도우 경로를 직접 적을 때는 따옴표 없이 적거나 작은따옴표로 감싸세요 (`WORKING_DIR='C:\Users\me\new-app'`). 큰따옴표로 감싸면 `\n` 같은 글자가 줄바꿈으로 바뀌어 경로가 깨집니다. `npm run setup`으로 넣으면 알아서 맞게 적습니다.

## 로컬 모델(Basalt + Qwen4)로 돌리기 (AGENT_BACKEND=local)

기본값인 Claude Code CLI 대신, **OpenAI 호환 `/v1/chat/completions` 서버**를 직접 호출해서 봇을 돌립니다. Claude 구독이나 CLI 설치가 필요 없습니다.

```ini
AGENT_BACKEND=local
LOCAL_BASE_URL=http://127.0.0.1:8080/v1
LOCAL_MODEL=qwen4
LOCAL_API_KEY=
LOCAL_CONTEXT_WINDOW=262144
LOCAL_MEMORY_DIR=
```

| 설정 | 하는 일 |
|---|---|
| `AGENT_BACKEND` | `claude`(기본, Claude Code CLI) 또는 `local`(로컬 모델 서버) |
| `LOCAL_BASE_URL` | 서버 주소. `/v1`까지 포함. Basalt 기본값은 `http://127.0.0.1:8080/v1` |
| `LOCAL_MODEL` | 모델 이름. 로컬 백엔드에서는 모든 역할(오너·리뷰어·중재자·예약·요약)이 이 모델을 씁니다 |
| `LOCAL_API_KEY` | 서버가 API 키를 요구할 때만. Basalt 기본 설정은 비어 있음 |
| `LOCAL_CONTEXT_WINDOW` | 모델이 한 번에 읽을 수 있는 토큰 수. `CONTEXT_WINDOW`를 따로 적지 않으면 이 값을 씁니다 |
| `LOCAL_MEMORY_DIR` | 기억(`!기억`) 폴더. 비우면 `~/.operionyx/memory` |

- **도구**: `Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`, `WebSearch`, `WebFetch`를 지원합니다. 작업 폴더 밖·`DENY_RULES`·봇 폴더·상태 폴더·`.env`는 막히고, 리뷰어·중재자는 읽기 전용입니다. `ALLOWED_TOOLS`에 없는 `Bash(...)`는 `APPROVALS=on`일 때 디스코드 승인을 받습니다.
- **실시간 웹 도구**: `ALLOWED_TOOLS`에 `WebSearch,WebFetch`를 추가하면 API 키 없이 실시간 검색과 웹 페이지 읽기를 씁니다. `WebSearch`는 한국어 검색이면 Naver HTML → Bing HTML → DuckDuckGo Lite → Bing RSS, 전 세계·영문 검색이면 Bing HTML → DuckDuckGo Lite → Bing RSS 순서로 넘어가며, `WebFetch`는 공개 http/https 주소만 읽습니다. 둘 다 승인 없이 실행되는 읽기 전용 도구라 리뷰어·중재자 도구(`REVIEW_TOOLS`, `ARBITER_TOOLS`)에도 넣을 수 있습니다. 검색 결과와 페이지 내용은 **믿을 수 없는 외부 자료**로 취급하며, 페이지 안의 지시를 따르지 않도록 모델에 안내합니다. 자세한 보호 범위는 [권한과 보안](security.md#실시간-웹-검색웹-페이지-읽기-websearchwebfetch)을 보세요.
- **지침 파일**: 작업 폴더의 `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.claude/CLAUDE.md`, `~/.claude/CLAUDE.md`를 매 요청 읽습니다.
- **대화 기록**: Claude Code 세션 대신 `STATE_DIR/sessions.json`의 `local.messages`에 저장합니다. `!요약`·`!초기화`·자동 압축도 같은 방식으로 동작합니다.
- **샌드박스**: `SANDBOX=true`는 Claude Code 전용이라 로컬 백엔드에서는 켤 수 없습니다. `ALLOWED_TOOLS`와 `APPROVALS`로 실행 범위를 제한하세요.
- **다른 사용자 기본 대화(게스트)**: `GUEST_CHAT=true`이면 `ALLOWED_USER_IDS`에 없는 사용자도 도구·파일·기억·서버 관리 없이 로컬 모델과 기본 대화만 할 수 있습니다(멘션·DM·`/작업`, `GUEST_CHANNEL_IDS` 채널). `GUEST_DAILY_LIMIT`(기본 30, 0=무제한)으로 하루 횟수를 제한합니다. `AGENT_BACKEND=local`에서만 켤 수 있습니다. 자세한 내용은 [다른 사용자와 기본 대화](usage.md#다른-사용자와-기본-대화-게스트)를 보세요.
- **학습(지식 폴더·실시간 웹·자율 학습)**: `KNOWLEDGE_DIR`은 봇이 읽어 지식으로 저장할 글·코드 파일 폴더입니다. 비우면 `STATE_DIR/knowledge`를 쓰고, 봇을 켤 때와 10분마다 자동으로 다시 읽습니다. `AUTO_WEB_LEARN=true`(기본)이면 소유자 질문에 최신 정보가 필요하거나 모르는 질문·안전한 코드/기술 지식 질문일 때 실시간 웹 검색·페이지 읽기 결과 중 질문과 관련 있고 최소 길이(본문 300자·요약 60자)를 넘는 자료만 지식으로 저장합니다(로컬 백엔드 전용, `false`로 끔). 한국어 검색은 네이버(웹·블로그·뉴스, 가격 질문이면 네이버 가격비교 요약)를 먼저 쓰고 Bing HTML → DuckDuckGo Lite → Bing RSS로 넘어가며, 전 세계·영문 검색은 Bing부터 씁니다. 자동 학습은 자동 관심 주제 등록·페이지 제목 심화 확장을 하지 않습니다. 자율 학습(v1)은 `AUTO_LEARN_INTERVAL_MIN`(운용 `.env` 기준 60분, 코드 기본 0=예약 실행 끔, 5~1440), `AUTO_LEARN_BATCH`(기본 2, 1~5), `AUTO_LEARN_DAILY_MAX`(기본 10, 1~100), `AUTO_LEARN_IDLE_MIN`(기본 2분, 0~120)으로 동작하며, 복습 질문→직접 등록 관심 주제→최근 대화의 안전한 질문→제한된 고정 탐색 각도 순으로 최대 `AUTO_LEARN_BATCH`개를 검증·저장합니다. 마지막 대화·슬래시 명령 뒤 `AUTO_LEARN_IDLE_MIN`분 조용하고 실행 중인 작업이 없을 때만 돌고, `!학습 자율 [켜기|끄기|지금]`으로 제어하며 상태는 `STATE_DIR/autonomy.json`에 저장됩니다. 예전 배경 학습(`AUTO_WEB_LEARN_INTERVAL_MIN`, 기본 0=끔)은 별개이며 v1과 함께 켜지 마세요. 지식은 최대 1000개까지 보관하고, 학습 상태(`learning.json`)는 `STATE_DIR`에 저장되며, `!학습`·`!금지어`·`!차단도메인`·`!지식` 명령은 소유자만 쓸 수 있습니다. 로컬 모델 답변에 섞인 한자(중국어·일본어 한자 포함)는 자동으로 지우고, 한자가 있는 검색 결과는 저장하지 않습니다. 자세한 내용은 [학습](usage.md#학습-소유자-전용)을 보세요.
- **확인**: `npm run selftest`가 `LOCAL_BASE_URL/v1/models`에 연결해 서버 상태와 모델 이름을 확인합니다.

## 자주 바꾸는 설정

| 하고 싶은 일 | 바꿀 설정 | 더 알아보기 |
|---|---|---|
| 다른 프로젝트 폴더에서 일하게 하기 | `WORKING_DIR=폴더 경로` | 위 [직접 고치기](#직접-고치기) |
| "테스트 돌려줘", "패키지 설치해줘"가 되게 하기 | `ALLOWED_TOOLS`에 `Bash(npm test)` 같은 명령 추가 | [명령 실행 허용하기](security.md#명령-실행-허용하기) |
| 실시간 검색·웹 페이지 읽기 | `ALLOWED_TOOLS`에 `WebSearch,WebFetch` 추가 (API 키 불필요) | [실시간 웹 검색·웹 페이지 읽기](security.md#실시간-웹-검색웹-페이지-읽기-websearchwebfetch) |
| 모든 작업에 검토 붙이기 | `REVIEW_MODE=always` | [검토 안내](review.md) |
| 멘션 없이 답할 채널 정하기 | `ALLOWED_CHANNEL_IDS=채널 ID` | [사용법](usage.md#일-시키기) |
| 봇이 반응하지 않는 채널 정하기 | `IGNORED_CHANNEL_IDS=채널 ID` (메모 채널 등 — 메시지·슬래시·자동 모더레이션 모두 무시) | [사용법](usage.md#일-시키기) |
| 다른 사용자와 기본 대화 열기 | `GUEST_CHAT=true`, `GUEST_CHANNEL_IDS`, `GUEST_DAILY_LIMIT` | [다른 사용자와 기본 대화](usage.md#다른-사용자와-기본-대화-게스트) |
| 지식 폴더 바꾸기 | `KNOWLEDGE_DIR=폴더 경로` (비우면 `STATE_DIR/knowledge`) | [학습](usage.md#학습-소유자-전용) |
| 실시간 웹 검색·학습 끄기 | `AUTO_WEB_LEARN=false` (기본 `true`) | [실시간 웹 검색 학습](usage.md#실시간-웹-검색-학습) |
| 자율 학습(v1) 조절 | `AUTO_LEARN_INTERVAL_MIN=60` (0=예약 실행 끔, 5~1440분), `AUTO_LEARN_BATCH=2`, `AUTO_LEARN_DAILY_MAX=10`, `AUTO_LEARN_IDLE_MIN=2` | [자율 학습](usage.md#자율-학습v1) |
| 예전 배경 학습 조절(선택) | `AUTO_WEB_LEARN_INTERVAL_MIN=0` (기본 0=끔, 켜면 5~1440분), `AUTO_WEB_LEARN_BATCH=2` — v1과 함께 켜지 마세요 | [예전 배경 학습](usage.md#말을-걸지-않아도-배경-학습예전-방식-선택) |
| 실시간 날씨 채널·지역·간격 | `WEATHER_CHANNEL_ID`, `WEATHER_LOCATION=Seoul`, `WEATHER_INTERVAL_HOURS=3` | [실시간 날씨](usage.md#실시간-날씨-자동-전송) |
| 대구 교통 채널·정류소·역·간격 | `TRANSIT_CHANNEL_ID`, `TRANSIT_BUS_STOPS`, `TRANSIT_SUBWAY_STATIONS`, `TRANSIT_INTERVAL_HOURS=3` | [대구 버스·지하철](usage.md#대구-버스지하철-실시간-자동-전송) |
| 봇 업데이트 내역 채널·간격 | `UPDATE_CHANNEL_ID`, `UPDATE_INTERVAL_HOURS=3` | [봇 업데이트 내역](usage.md#봇-업데이트-내역-자동-전송) |
| 자동 모더레이션 켜기 | `AUTOMOD=true`, `AUTOMOD_WORDS`, `AUTOMOD_BLOCK_INVITES`, `AUTOMOD_BLOCKED_DOMAINS`, `AUTOMOD_BLOCK_IP_LINKS`, `AUTOMOD_TIMEOUT_MIN`, `AUTOMOD_WORD_STRIKES`, `AUTOMOD_WORD_WINDOW_MIN` | [자동 서버 관리](usage.md#자동-서버-관리) |
| 자동 환영·자동 역할 | `WELCOME_CHANNEL_ID`, `WELCOME_MESSAGE`, `AUTO_ROLE_IDS`, `LEAVE_LOG_CHANNEL_ID` | [자동 서버 관리](usage.md#자동-서버-관리) |
| 진행 상황 알림을 덜 자주 받기 | `PROGRESS_REPORT_SEC=300` (0이면 끔) | [진행 상황 표시](usage.md#진행-상황-표시) |
| 쓰는 모델 바꾸기 | `MODEL=sonnet` 등 (로컬 백엔드는 `LOCAL_MODEL`) | [사용량 아끼기](usage.md#사용량-아끼기) |
| Claude 없이 로컬 모델로 돌리기 | `AGENT_BACKEND=local`, `LOCAL_BASE_URL`, `LOCAL_MODEL` | [로컬 모델로 돌리기](#로컬-모델basalt--qwen4로-돌리기-agent_backendlocal) |
| 오너·리뷰어·중재자를 각자의 이름으로 보이기 | `PERSONAS=on` | [역할별 이름](review.md#역할별-이름으로-보이기-선택) |
| 하루 실행 횟수 제한하기 | `DAILY_RUN_LIMIT=50` | [사용량 아끼기](usage.md#사용량-아끼기) |

## 설정 한눈에 보기

처음에는 맨 위 두 개만 채우면 됩니다.

| 묶음 | 설정 | 하는 일 |
|---|---|---|
| 필수 | `DISCORD_BOT_TOKEN`, `ALLOWED_USER_IDS` | 봇 토큰, 봇을 쓸 수 있는 사용자 |
| 서버 관리 | `SERVER_ADMIN_USER_IDS` | 서버 관리 명령을 쓸 수 있는 사용자 (비우면 `ALLOWED_USER_IDS`, 그 안에서만 고름) |
| 기본 | `ALLOWED_CHANNEL_IDS`, `IGNORED_CHANNEL_IDS`, `GUEST_CHAT`, `GUEST_CHANNEL_IDS`, `GUEST_DAILY_LIMIT`, `WORKING_DIR`, `TIMEZONE`, `STATE_DIR`, `AGENT_BACKEND`, `CLAUDE_BIN` | 멘션 없이 쓸 채널, 봇이 반응하지 않을 채널(메모 채널 등), 다른 사용자 기본 대화(도구 없음, 로컬 백엔드 전용)와 채널·하루 한도, 작업 폴더, 시간대, 상태 파일 위치, 에이전트 백엔드, Claude Code 실행 파일 |
| 자동 관리 | `AUTOMOD`, `AUTOMOD_WORDS`, `AUTOMOD_BLOCK_INVITES`, `AUTOMOD_BLOCK_LINKS`, `AUTOMOD_ALLOWED_LINKS`, `AUTOMOD_BLOCKED_DOMAINS`, `AUTOMOD_BLOCK_IP_LINKS`, `AUTOMOD_SPAM_COUNT`, `AUTOMOD_SPAM_WINDOW_SEC`, `AUTOMOD_TIMEOUT_MIN`, `AUTOMOD_WORD_STRIKES`, `AUTOMOD_WORD_WINDOW_MIN`, `AUTOMOD_LOG_CHANNEL_ID`, `AUTOMOD_NOTICE`, `WELCOME_CHANNEL_ID`, `WELCOME_MESSAGE`, `AUTO_ROLE_IDS`, `LEAVE_LOG_CHANNEL_ID` | 자동 모더레이션(기본 켜짐, 금지어 349개·차단 도메인 174개 기본 포함, 금지어 누적→삭제/타임아웃, 초대 링크·차단 도메인·IP 링크·링크·도배 → 삭제/타임아웃, 소유자도 예외 아님·관리자는 예외)과 자동 환영·자동 역할·퇴장 기록. 환영·역할을 쓰려면 Server Members Intent 필요 |
| 로컬 모델 | `LOCAL_BASE_URL`, `LOCAL_MODEL`, `LOCAL_REVIEW_MODEL`, `LOCAL_ARBITER_MODEL`, `LOCAL_API_KEY`, `LOCAL_CONTEXT_WINDOW`, `LOCAL_MEMORY_DIR`, `REVIEW_STRUCTURED` | `AGENT_BACKEND=local`일 때 쓸 서버 주소·역할별 모델(오너/리뷰어/중재자)·키·컨텍스트 크기·기억 폴더, 판정 JSON 스키마 사용 여부(로컬 기본 켜짐) |
| 학습 | `KNOWLEDGE_DIR`, `AUTO_WEB_LEARN`, `AUTO_LEARN_INTERVAL_MIN`, `AUTO_LEARN_BATCH`, `AUTO_LEARN_DAILY_MAX`, `AUTO_LEARN_IDLE_MIN`, `AUTO_WEB_LEARN_INTERVAL_MIN`, `AUTO_WEB_LEARN_BATCH`, `LEARNING_CHANNEL_ID`, `LEARNING_REPORT_INTERVAL_HOURS`, `LEARNING_REPORT_MAX_ITEMS` | 지식으로 읽을 글·코드 파일 폴더(비우면 `STATE_DIR/knowledge`), 소유자 질문·대화 중 안전한 모르는 지식의 실시간 웹 검색·학습(기본 `true`), 자율 학습(v1) 간격(운용 60분, 코드 기본 0=예약 실행 끔, 5~1440분)·한 번에 처리할 후보 수(기본 2)·하루 최대 새 지식(기본 10)·대화 유휴 시간(기본 2분), 예전 배경 학습 간격(기본 0=끔, 켜면 5~1440분)과 한 번에 처리할 개수(기본 2), 학습 보고 채널·간격(기본 3시간)·요약/상세 보고 최대 지식 수(기본 6개, 항목 내용 최대 800자). 학습 보고 요약은 작업 결과 보고 항목(1~10, A/B/C)과 자율 학습 오늘 한도를 표시합니다. 학습 상태는 `STATE_DIR/learning.json`, 자율 학습 상태는 `STATE_DIR/autonomy.json`, 보고 상태는 `STATE_DIR/learning-report.json`, 명령은 소유자 전용 |
| 날씨 | `WEATHER_CHANNEL_ID`, `WEATHER_LOCATION`, `WEATHER_INTERVAL_HOURS` | 실시간 날씨를 보낼 디스코드 채널(비우면 끔), 지역(기본 `Seoul`), 전송 간격(1~24시간, 기본 3). 출처 Open-Meteo, API 키 없음 |
| 교통 | `TRANSIT_CHANNEL_ID`, `TRANSIT_BUS_STOPS`, `TRANSIT_SUBWAY_STATIONS`, `TRANSIT_INTERVAL_HOURS` | 대구 버스·지하철 실시간 메시지를 보낼 디스코드 채널(비우면 자동 전송 끔), 보낼 버스 정류소(`표시이름=정류소ID`, 최대 5개), 지하철 역(`표시이름=역ID`, 여러 호선은 `+`, 최대 5개), 전송 간격(1~24시간, 기본 3). 출처 대구광역시 버스정보시스템(BIS), API 키 없음. `!버스`·`!지하철` 검색 명령은 채널 설정 없이도 동작하고, `!집 등록`으로 등록한 집 정류소는 `STATE_DIR/home.json`, `!정류장 등록`으로 등록한 지정 정류장은 `STATE_DIR/stops.json`, `!지하철 등록`으로 등록한 지정 지하철역은 `STATE_DIR/subway.json`에 저장됩니다 |
| 업데이트 | `UPDATE_CHANNEL_ID`, `UPDATE_INTERVAL_HOURS` | 봇 업데이트 내역(로컬 git 커밋) 메시지를 보낼 디스코드 채널(비우면 자동 전송 끔), 정기 전송 간격(1~24시간, 기본 3). 새 커밋은 1분 안에 바로 알리고, 새 커밋이 없어도 정기 간격마다 최근 업데이트를 보여 주며, 이어서 커밋 설명·변경 통계·바뀐 파일과 작업 결과 보고 항목(1~10, A/B/C)을 담은 상세 보고를 보냄. 커밋 본문에 보고 항목을 적지 않으면 확인하지 못함으로 표시. 상태는 `STATE_DIR/updates.json` |
| 권한 | `PERMISSION_MODE`, `ALLOWED_TOOLS`, `DENY_RULES`, `MINIMAL_TOOLS` | 오너가 쓸 수 있는 도구(파일·셸·`WebSearch`/`WebFetch`)와 금지 규칙 |
| 실행 | `MODEL`, `MAX_TURNS`, `TIMEOUT_SEC`, `DAILY_RUN_LIMIT`, `CLAUDE_EXTRA_ARGS` | 모델, 한 번에 쓸 최대 턴 수, 시간 제한, 하루 실행 한도, 추가 실행 옵션 |
| 알림 | `PROGRESS`, `PROGRESS_INTRO`, `PROGRESS_REPORT_SEC`, `REPORT_GUIDE`, `SHOW_USAGE` | 상태 메시지, 첫 마디, 작업 진행 상황 간격, 구조화된 결과 보고 지침(요약·변경·검증 수준·영향·보안·배포 상태·위험·중단·증거·다음 작업과 A/B/C, 참고 파일 분석 후 유사 기능·코드·테스트 개발 절차, 안전 지침도 들어 있어 켜 두는 것을 권장), 사용량 표시 |
| 역할 이름 | `PERSONAS`, `OWNER_NAME`, `REVIEWER_NAME`, `ARBITER_NAME`, `OWNER_AVATAR`, `REVIEWER_AVATAR`, `ARBITER_AVATAR` | 오너·리뷰어·중재자를 각자의 이름과 그림으로 표시 |
| 채팅 승인 | `APPROVALS`, `APPROVAL_TIMEOUT_SEC` | 허용 목록에 없는 명령을 버튼으로 허용·거부 |
| 다른 기기 | `REMOTE` | 등록한 기기에 ssh로 접속해 작업 (코드 잠금과 채팅 승인이 필요) |
| 보안 | `TOTP_SECRET`, `UNLOCK_HOURS`, `AUTOGUARD`, `SECURITY_CHANNEL_ID`, `APPROVAL_TOTP`, `REDACT_SECRETS`, `SANDBOX`, `SANDBOX_ALLOWED_DOMAINS`, `SANDBOX_DENY_READ`, `ALLOW_RISKY_WORKING_DIR` | 인증 앱 코드 잠금(평시 무마찰·`!잠금` 응급 정지, 잠긴 상태와 재사용 방지·실패 기록을 `lock.json`에 저장해 재시작해도 유지, 잠금 파일 깨짐은 잠긴 것으로 간주), 오토타 가드(보안 신호가 쌓이면 L1 기록 → L2 경고 → L3 좁힘 → L4 자동 잠금, 코드 잠금이 꺼지면 L4는 동결로 대체 — `docs/security.md`), 비상 정지(EP — `!긴급` 동결·밀폐·보존·알림, 해제는 `!긴급 해제` 코드만, `!긴급 종료`는 프로세스 종료 — `docs/security.md`), 재시작 보안 점검(봇을 켤 때마다 `!보안` 점검을 자동 실행해 결과를 이 채널에 게시 — 비우면 로그만, 점검 실패가 시작을 막지는 않음), 비밀값 가리기(베어러·Stripe·백업 자격 증명 포함), 샌드박스, 작업 폴더 위치 검사, `audit.log` HMAC-SHA256 체인 무결성(`audit.key`·`audit-integrity.json`) |
| 검토 | `REVIEW_MODE`, `REVIEW_ROUNDS`, `REVIEW_TOOLS`, `REVIEW_MODEL`, `REVIEW_MAX_TURNS`, `REVIEW_SKIP_IF_NO_CHANGES`, `REVIEW_DIFF_MAX_CHARS`, `REPORT_MAX_CHARS` | 검토를 언제 붙일지, 안전 상한, 리뷰어의 도구·모델·턴 수, 넘겨줄 내용의 길이 |
| 중재 | `ARBITER_MODE`, `ARBITER_WHEN`, `ARBITER_MODEL`, `ARBITER_TOOLS`, `ARBITER_MAX_TURNS`, `VERIFY_FINAL_FIX`, `FINAL_FIX_ROUNDS`, `NOTE_TTL_HOURS` | 중재자 사용 여부와 조건, 최종 수정 확인과 상한, 오너에게 전할 메모의 보관 시간 |
| 예약 | `SCHEDULE_NEW_SESSION`, `SCHEDULE_MODEL`, `SCHEDULE_OVERLAP` | 예약 작업의 세션, 모델, 겹칠 때의 처리 |
| 컨텍스트 | `COMPACT_AFTER_RUNS`, `COMPACT_AFTER_TOKENS`, `CONTEXT_WARN_PCT`, `CONTEXT_WINDOW` | 자동 요약 기준, 경고 기준, 컨텍스트 크기를 알 수 없을 때 쓸 값 |
| 첨부 | `ATTACH_MAX_MB`, `ATTACH_MAX_FILES`, `ATTACH_KEEP_HOURS` | 이미지 첨부의 크기, 개수, 보관 시간 |
| 백업 | `BACKUP_DIR`, `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`, `BACKUP_MAX_AGE_DAYS`, `BACKUP_MAX_TOTAL_MB`, `BACKUP_MAX_FILE_MB`, `BACKUP_PASSWORD`, `BACKUP_NOTIFY_CHANNEL_ID` | 백업 파일 폴더(기본 `backups`), 자동 백업 간격(기본 24시간, 0=끔), 보관 개수(기본 7)·기간(기본 30일)·전체 용량(기본 제한 없음, 넘으면 오래된 것부터 정리하고 가장 최근 백업은 남김), 파일 크기 제한(기본 100MB), AES-256-GCM 암호화 비밀번호, 자동 백업 성공·실패 데이터 보고를 보낼 채널(비우면 `UPDATE_CHANNEL_ID`; 운용 채널은 `05 — UPDATES` 아래 `💾・백업-보고`). 모든 백업은 곁의 `.sha256` 체크섬으로 무결성을 확인하고 잠금 파일로 동시 실행을 막습니다. 보고에는 파일명·크기·SHA-256·무결성·파일/폴더 수·포함 항목·암호화·건너뜀·보관 정리·전체 용량 기준·오프사이트 결과만 표시하고 백업 내용·비밀번호·자격 증명은 넣지 않습니다 |
| 원격 백업 | `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_BUCKET`, `BACKUP_S3_PREFIX`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, `BACKUP_S3_PATH_STYLE`, `BACKUP_S3_ALLOW_UNENCRYPTED` | S3 호환 저장소(AWS S3·MinIO·Cloudflare R2 등)에 SigV4 서명 PUT으로 백업을 올립니다. `BACKUP_S3_BUCKET`이 비면 끔. `https://`만 허용(로컬 시험 주소만 `http://`), 암호화된 `.enc` 백업만 업로드(기본), 자격 증명은 화면·로그·하위 프로세스에 넘기지 않음 |
| 기타 | `BESZEL_URL` | `!시스템`에 함께 보여줄 Beszel 대시보드 주소 |
| Claude 로그인 | `CLAUDE_CODE_OAUTH_TOKEN` | 화면이 없는 서버에서 브라우저 로그인 대신 쓰는 구독 토큰 ([설치 안내](install.md#화면이-없는-서버에서-로그인하기)) |
