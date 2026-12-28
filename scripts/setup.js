// 터미널(cmd, PowerShell, 터미널 앱)에서 물음에 답하면서 .env를 만드는 설정 도우미.
//   npm run setup               물음에 답하며 설정. 처음이면 꼭 필요한 것만 묻고, 다시 실행하면 모든 항목을 지금 값과 함께 묻는다
//   npm run setup -- --full     처음이어도 모든 항목을 묻는다        (--quick: 다시 실행할 때도 꼭 필요한 것만)
//   npm run setup -- --show     지금 설정과 각 항목의 설명만 보여줌 (아무것도 바꾸지 않음)
// 토큰 같은 비밀값은 화면에 다시 보여주지 않고, .env 말고는 어디에도 남기지 않는다.
// 토큰이 맞는지는 디스코드에만 물어본다 (봇이 켜질 때 하는 것과 같은 확인).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import util from "node:util";
import { generateSecret, otpauthUri, tightenFiles, verifyTotp, workingDirProblems } from "../security.js";
import { requireNode } from "../version.js";

const BOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ── 값 검사 ──────────────────────────────────────────
export const yes = (v) => /^(1|true|yes|on|y|ㅛ|예|네|응)$/i.test(String(v ?? "").trim());
const no = (v) => /^(0|false|no|off|n|ㅜ|아니오|아니요|아니)$/i.test(String(v ?? "").trim());

/** 예/아니오 답을 읽는다. 알아들을 수 없으면 null. */
export function parseYesNo(answer, fallback) {
  const a = String(answer ?? "").trim();
  if (!a) return fallback;
  if (yes(a)) return true;
  if (no(a)) return false;
  return null;
}

/** 탐색기의 '경로로 복사'나 터미널에 끌어다 놓기로 붙여 넣은 경로는 따옴표로 감싸여 있다. 한 겹 벗긴다. */
export function unquote(v) {
  const t = String(v ?? "").trim();
  const m = t.match(/^(["'])(.*)\1$/);
  return m ? m[2].trim() : t;
}

/** 봇 토큰 꼴인지. 문제가 있으면 이유를, 없으면 ""를 돌려준다. */
export function tokenProblem(v) {
  const t = String(v ?? "").trim();
  if (!t) return "토큰이 비어 있어요.";
  if (/\s/.test(t)) return "토큰에 빈칸이 들어 있어요. 복사한 값을 그대로 붙여 넣으세요.";
  if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t)) {
    return "디스코드 봇 토큰 꼴이 아니에요. 개발자 포털의 Bot → Reset Token에서 복사한 값이어야 해요 (점으로 나뉜 세 덩어리).";
  }
  return "";
}

/** '123, 456' → '123,456'. 숫자 ID가 아니면 오류. */
export function parseIds(v, { allowEmpty = false } = {}) {
  const parts = String(v ?? "").split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return allowEmpty ? { value: "" } : { error: "하나 이상 넣어야 해요." };
  const bad = parts.find((p) => !/^\d{15,22}$/.test(p));
  if (bad) return { error: `'${bad.slice(0, 30)}'은(는) 디스코드 ID가 아니에요. ID는 숫자로만 된 17~20자리 값이에요 (개발자 모드를 켜고 '사용자 ID 복사').` };
  return { value: [...new Set(parts)].join(",") };
}

/** ~ 로 시작하는 경로를 홈 폴더 기준으로 푼다. */
export function expandHome(p, home = os.homedir()) {
  const s = String(p ?? "").trim();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(home, s.slice(2));
  return s;
}

/** 비밀값을 화면에 보여줄 때: 끝 4자리만 남긴다. */
export const mask = (v) => {
  const s = String(v ?? "");
  if (!s) return "(없음)";
  return s.length <= 8 ? "****" : `****${s.slice(-4)} (${s.length}자)`;
};

// ── .env 읽고 쓰기 ───────────────────────────────────
/** .env에 적을 값으로 바꾼다. 빈칸이나 #이 있으면 따옴표로 감싼다. */
export function envValue(v) {
  const s = String(v ?? "");
  if (/[\r\n]/.test(s)) throw new Error("값에 줄바꿈을 넣을 수 없어요.");
  if (s === "" || !/[\s#"'`]/.test(s)) return s;
  if (!s.includes("'")) return `'${s}'`;
  // 큰따옴표 안에서는 윈도우 경로의 \n 이 줄바꿈으로 읽히므로 마지막에 쓴다
  if (!s.includes("`")) return `\`${s}\``;
  if (!s.includes('"') && !s.includes("\\n")) return `"${s}"`;
  throw new Error("값에 작은따옴표와 ` 를 함께 쓸 수 없어요.");
}

/**
 * .env 내용(text)에서 updates의 항목만 바꾼 새 내용을 돌려준다.
 * 설명 줄과 다른 항목은 그대로 두고, 없는 항목은 맨 끝에 덧붙인다.
 * 같은 항목이 여러 번 적혀 있으면 모두 바꾼다: 봇은 맨 마지막 것을 읽으므로, 하나만 바꾸면 바꾼 것이 먹지 않는다.
 */
export function applyEnv(text, updates) {
  const lines = String(text ?? "").split(/\r?\n/);
  const left = new Map(Object.entries(updates));
  const out = lines.map((line) => {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
    if (!m || !Object.hasOwn(updates, m[1])) return line;
    left.delete(m[1]);
    return `${m[1]}=${envValue(updates[m[1]])}`;
  });
  if (left.size) {
    while (out.length && out.at(-1) === "") out.pop();
    out.push("", "# ── 설정 도우미(npm run setup)가 덧붙인 항목 ──");
    for (const [k, v] of left) out.push(`${k}=${envValue(v)}`);
  }
  return out.join("\n").replace(/\n*$/, "\n");
}

/** .env 내용을 { 이름: 값 }으로 읽는다. */
export const readEnv = (text) => util.parseEnv(String(text ?? ""));

// ── 디스코드에 물어보기 ──────────────────────────────
// 봇에 필요한 권한: 채널 보기, 메시지 보내기, 링크 첨부(카드), 메시지 기록 보기. 역할별 이름을 쓰면 웹후크 관리도.
const PERM = { view: 1 << 10, send: 1 << 11, embed: 1 << 14, history: 1 << 16, webhooks: 1 << 29 };

/** 봇을 서버에 초대하는 주소. 개발자 포털의 URL Generator에서 고르는 것과 같은 주소를 만들어 준다. */
export function inviteUrl(appId, { personas = false } = {}) {
  const permissions = PERM.view + PERM.send + PERM.embed + PERM.history + (personas ? PERM.webhooks : 0);
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(appId)}&scope=bot+applications.commands&permissions=${permissions}`;
}

/**
 * 토큰이 맞는지 디스코드에 물어본다.
 *   { status: "ok", id, name, intent, guilds }   intent: Message Content Intent가 켜졌는지 (모르면 null), guilds: 들어가 있는 서버 수 (모르면 null)
 *   { status: "bad" }                            디스코드가 토큰을 거부함
 *   { status: "unknown" }                        연결하지 못했거나 답을 알 수 없음
 */
export async function checkDiscord(token, { fetchImpl = fetch } = {}) {
  const get = async (pathname) => {
    const res = await fetchImpl(`https://discord.com/api/v10${pathname}`, {
      headers: { Authorization: `Bot ${token}`, "User-Agent": "DiscordBot (claude-discord-bot setup, 1.0)" },
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: res.ok ? await res.json() : null };
  };
  try {
    const me = await get("/users/@me");
    if (me.status === 401) return { status: "bad" };
    if (!me.body?.id) return { status: "unknown" };
    const out = { status: "ok", id: String(me.body.id), name: String(me.body.username ?? ""), intent: null, guilds: null };
    // 아래 둘은 덤으로 알아보는 것이라, 못 읽어도 설정은 그대로 진행한다
    try {
      const app = await get("/applications/@me");
      if (app.body) out.intent = (BigInt(app.body.flags ?? 0) & ((1n << 18n) | (1n << 19n))) !== 0n;
    } catch {}
    try {
      const guilds = await get("/users/@me/guilds");
      if (Array.isArray(guilds.body)) out.guilds = guilds.body.length;
    } catch {}
    return out;
  } catch {
    return { status: "unknown" };
  }
}

// ── 작업 폴더 준비 ───────────────────────────────────
const runGit = (args) => {
  const r = spawnSync("git", args, { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
  return { ok: r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
};

/**
 * 작업 폴더가 없으면 만들고, git 저장소가 아니면 저장소로 만든다 (검토 기능은 git으로 바뀐 곳을 알아본다).
 * 이미 파일이 들어 있는 폴더는 물어본 뒤에만 저장소로 만든다.
 * 돌려주는 값: "repo"(이미 저장소) · "init"(저장소로 만듦) · "skipped"(그대로 둠) · "nogit"(git이 없음) · "failed"
 */
export async function prepareWorkingDir(dir, io, { git = runGit } = {}) {
  const { say } = io;
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      say(`  ✓ 작업 폴더를 만들었어요: ${dir}`);
    }
  } catch (e) {
    say(`  ⚠ 작업 폴더를 만들지 못했어요 (${e.code || e.message}): ${dir}`);
    return "failed";
  }
  if (!git(["--version"]).ok) {
    say("  (git이 없어서 작업 폴더를 git 저장소로 만들지 못했어요. 검토 기능을 쓰려면 git을 설치한 뒤 그 폴더에서 git init 을 하세요.)");
    return "nogit";
  }
  if (git(["-C", dir, "rev-parse", "--is-inside-work-tree"]).ok) return "repo";
  if (fs.readdirSync(dir).length) {
    say("  작업 폴더가 git 저장소가 아니에요. 검토 기능은 git으로 바뀐 곳을 알아보기 때문에, 저장소로 만들어 두길 권해요.");
    say("  (폴더 안에 .git 폴더가 하나 생길 뿐, 들어 있는 파일은 바뀌지 않아요.)");
    const a = await io.ask("  지금 git 저장소로 만들까요? [Y/n] ");
    if (a === null || parseYesNo(a, true) !== true) {
      say("  그대로 둡니다. 나중에 그 폴더에서 git init 을 하면 돼요.");
      return "skipped";
    }
  }
  const r = git(["init", "-q", dir]);
  if (!r.ok) {
    say(`  ⚠ git 저장소로 만들지 못했어요: ${r.out.split("\n")[0]}`);
    return "failed";
  }
  say("  ✓ 작업 폴더를 git 저장소로 만들었어요.");
  return "init";
}

// ── 설정 항목 설명 (--show와 요약에 씀) ───────────────
export const ITEMS = [
  ["필수", "DISCORD_BOT_TOKEN", "봇 토큰. 디스코드 개발자 포털에서 복사한 값", { secret: true }],
  ["필수", "ALLOWED_USER_IDS", "봇을 쓸 수 있는 사람의 디스코드 사용자 ID (쉼표로 여러 명)"],
  ["보안", "SERVER_ADMIN_USER_IDS", "서버 관리 명령을 쓸 수 있는 사용자 ID (비우면 ALLOWED_USER_IDS, 그 안에서만 고름)"],
  ["기본", "GUEST_CHAT", "다른 사용자도 도구 없는 기본 대화만 하게 함 (AGENT_BACKEND=local 전용)"],
  ["기본", "GUEST_CHANNEL_IDS", "멘션 없이 게스트가 대화할 채널 ID. 비우면 멘션과 DM만"],
  ["기본", "GUEST_DAILY_LIMIT", "게스트 한 명이 하루에 대화할 수 있는 횟수 (0 = 무제한)"],
  ["자동 관리", "AUTOMOD", "자동 모더레이션: 초대 링크·금지어·도배 메시지를 지우고 타임아웃 (기본 켜짐, 봇에 메시지 관리·타임아웃 권한 필요)"],
  ["자동 관리", "AUTOMOD_WORDS", "자동으로 막을 금지어 (쉼표로 구분, 대소문자 무시, 비우면 기본 목록 349개 사용)"],
  ["자동 관리", "AUTOMOD_TIMEOUT_MIN", "자동 모더레이션에 걸린 멤버를 타임아웃할 분 (0 = 삭제만)"],
  ["자동 관리", "AUTOMOD_WORD_STRIKES", "금지어를 몇 번 쓰면 타임아웃할지 (기본 3, 1 = 처음부터, 0 = 삭제만)"],
  ["자동 관리", "AUTOMOD_WORD_WINDOW_MIN", "금지어 횟수를 세는 시간 범위(분). 지나면 횟수 초기화"],
  ["자동 관리", "AUTOMOD_BLOCKED_DOMAINS", "항상 차단할 위험 도메인 (쉼표, 하위 도메인·http 없는 도메인도 차단, 비우면 기본 목록 174개 사용)"],
  ["자동 관리", "AUTOMOD_BLOCK_IP_LINKS", "IP 주소를 직접 가리키는 링크 차단 (기본 켜짐, 악성 다운로드·피싱 위험)"],
  ["자동 관리", "WELCOME_CHANNEL_ID", "새 멤버 환영 메시지를 보낼 채널 ID (Server Members Intent 필요)"],
  ["자동 관리", "WELCOME_MESSAGE", "환영 문구. {user}·{name}·{server}를 쓸 수 있음"],
  ["자동 관리", "AUTO_ROLE_IDS", "새 멤버에게 자동으로 줄 역할 ID (쉼표로 구분, Server Members Intent 필요)"],
  ["자동 관리", "LEAVE_LOG_CHANNEL_ID", "멤버가 나갔을 때 기록할 채널 ID (Server Members Intent 필요)"],
  ["학습", "KNOWLEDGE_DIR", "지식으로 읽을 글·코드 파일 폴더 (비우면 STATE_DIR/knowledge)"],
  ["학습", "AUTO_WEB_LEARN", "소유자 질문에 최신 정보가 필요하면 실시간 웹 검색·학습 및 배경 학습 (on/off, 기본 on)"],
  ["학습", "AUTO_WEB_LEARN_INTERVAL_MIN", "배경 웹 학습 간격(분). 말을 걸지 않아도 관심 주제·복습 질문을 학습 (0=배경 학습 끔, 기본 15)"],
  ["학습", "AUTO_WEB_LEARN_BATCH", "한 번의 배경 학습에서 처리할 최대 항목 수 (1~5, 기본 2)"],
  ["학습", "LEARNING_CHANNEL_ID", "봇이 새로 배운 지식·학습 활동을 보고할 디스코드 채널 ID (비우면 자동 보고 끔)"],
  ["학습", "LEARNING_REPORT_INTERVAL_HOURS", "학습 보고를 몇 시간마다 보낼지 (1~24, 기본 3)"],
  ["학습", "LEARNING_REPORT_MAX_ITEMS", "학습 보고 카드에 보여 줄 최근 지식 최대 개수 (1~20, 기본 6)"],
  ["학습", "AUTO_LEARN_INTERVAL_MIN", "자율 학습(v1) 실행 간격(분, 0=예약 실행 끔, 5~1440, 기본 60)"],
  ["학습", "AUTO_LEARN_BATCH", "자율 학습 한 번에 시도할 최대 후보 수 (1~5, 기본 2)"],
  ["학습", "AUTO_LEARN_DAILY_MAX", "자율 학습 하루 최대 새 지식 수 (1~100, 기본 10)"],
  ["학습", "AUTO_LEARN_IDLE_MIN", "마지막 대화 후 자율 학습을 시작하기까지 기다릴 분 (0~120, 기본 2)"],
  ["날씨", "WEATHER_CHANNEL_ID", "실시간 날씨를 받을 디스코드 채널 ID (비우면 날씨 자동 전송 끔)"],
  ["날씨", "WEATHER_LOCATION", "날씨 지역 (Open-Meteo 지명, 영문 권장: Seoul, Busan … 주요 한글 도시 이름도 지원)"],
  ["날씨", "WEATHER_INTERVAL_HOURS", "날씨를 몇 시간마다 보낼지 (1~24, 기본 3)"],
  ["교통", "TRANSIT_CHANNEL_ID", "대구 버스·지하철 실시간 정보를 받을 디스코드 채널 ID (비우면 자동 전송 끔)"],
  ["교통", "TRANSIT_BUS_STOPS", "주기적으로 보낼 버스 정류소 (표시이름=정류소ID, 쉼표 구분, 최대 5개. 예: 동대구역=7011006700)"],
  ["교통", "TRANSIT_SUBWAY_STATIONS", "주기적으로 보낼 지하철 역 (표시이름=역ID, 여러 호선은 +, 쉼표 구분, 최대 5개. 예: 동대구역=135)"],
  ["교통", "TRANSIT_INTERVAL_HOURS", "대구 교통 정보를 몇 시간마다 보낼지 (1~24, 기본 3)"],
  ["업데이트", "UPDATE_CHANNEL_ID", "봇 업데이트 내역(로컬 git 커밋)을 받을 디스코드 채널 ID (비우면 자동 전송 끔)"],
  ["업데이트", "UPDATE_INTERVAL_HOURS", "봇 업데이트 내역을 몇 시간마다 보낼지 (1~24, 기본 3)"],
  ["백업", "BACKUP_INTERVAL_HOURS", "자동 백업 간격(시간, 0 = 끔, 기본 24)"],
  ["백업", "BACKUP_KEEP", "최근 몇 개까지 백업을 보관할지 (0 = 제한 없음, 기본 7)"],
  ["백업", "BACKUP_MAX_AGE_DAYS", "며칠이 지난 백업을 지울지 (0 = 제한 없음, 기본 30)"],
  ["백업", "BACKUP_MAX_TOTAL_MB", "전체 백업 용량 제한(MB, 0 = 제한 없음). 넘으면 오래된 것부터 정리하고 가장 최근 백업은 남김"],
  ["백업", "BACKUP_MAX_FILE_MB", "작업 폴더에서 이 크기(MB)를 넘는 파일은 건너뜀 (0 = 제한 없음, 기본 100)"],
  ["백업", "BACKUP_PASSWORD", "백업 암호화 비밀번호 (비우면 암호화 안 함, AES-256-GCM)", { secret: true }],
  ["백업", "BACKUP_NOTIFY_CHANNEL_ID", "자동 백업 성공·실패 알림 채널 ID (비우면 UPDATE_CHANNEL_ID)"],
  ["원격 백업", "BACKUP_S3_ENDPOINT", "S3 호환 저장소 주소 (https://, 비우면 AWS S3 기본 주소)"],
  ["원격 백업", "BACKUP_S3_REGION", "S3 리전 (기본 us-east-1)"],
  ["원격 백업", "BACKUP_S3_BUCKET", "S3 버킷 이름 (비우면 원격 백업 끔)"],
  ["원격 백업", "BACKUP_S3_PREFIX", "S3 객체 키 앞에 붙일 경로 (기본 operionyx/)"],
  ["원격 백업", "BACKUP_S3_ACCESS_KEY", "S3 액세스 키 (화면에 가려서 표시)", { secret: true }],
  ["원격 백업", "BACKUP_S3_SECRET_KEY", "S3 비밀 키 (화면에 가려서 표시, 하위 프로세스에 넘기지 않음)", { secret: true }],
  ["원격 백업", "BACKUP_S3_PATH_STYLE", "경로 스타일 주소 사용 (비우면 AWS는 가상 호스트, 그 밖은 경로 스타일)"],
  ["원격 백업", "BACKUP_S3_ALLOW_UNENCRYPTED", "암호화하지 않은 백업도 원격에 올리도록 허용 (기본 false, 권장하지 않음)"],
  ["기본", "WORKING_DIR", "Claude가 작업할 폴더. 봇 폴더와 달라야 하고, 홈 폴더 전체는 안 됨"],
  ["기본", "ALLOWED_CHANNEL_IDS", "멘션 없이 써도 되는 채널 ID. 비우면 DM과 멘션만 받음"],
  ["기본", "IGNORED_CHANNEL_IDS", "봇이 메시지·슬래시 명령·자동 모더레이션에 반응하지 않을 채널 ID (쉼표로 구분, 메모 채널 등)"],
  ["기본", "MODEL", "쓸 모델 (opus, sonnet, haiku 등). 비우면 Claude Code 기본값"],
  ["알림", "PROGRESS", "작업 중에 무엇을 하는지 상태 메시지로 보여줌"],
  ["알림", "PROGRESS_REPORT_SEC", "작업이 길어지면 이 시간(초)마다 작업 진행 상황을 새 메시지로 알림. 0이면 끔"],
  ["알림", "PERSONAS", "오너·리뷰어·중재자를 각자의 이름으로 표시 (봇에 '웹후크 관리' 권한 필요)"],
  ["검토", "REVIEW_MODE", "command: !review를 붙였을 때만 검토 / always: 항상 검토 / off: 검토 안 함"],
  ["보안", "TOTP_SECRET", "인증 앱 코드 잠금의 비밀값. 있으면 !잠금(응급 정지)을 !잠금해제 코드로만 풀 수 있음", { secret: true }],
  ["보안", "UNLOCK_HOURS", "코드를 한 번 넣으면 '풀린 세션'으로 기록하는 시간"],
  ["보안", "SECURITY_CHANNEL_ID", "재시작 보안 점검 결과를 올릴 디스코드 채널 ID (봇을 켤 때마다 !보안 점검을 자동 실행. 비우면 로그만)"],
  ["보안", "AUTOGUARD", "오토타 가드: 보안 신호가 쌓이면 L1 기록 → L2 경고 → L3 좁힘 → L4 자동 잠금으로 좁힘 (꺼면 기록만)"],
  ["보안", "APPROVALS", "허용 목록에 없는 명령을 디스코드 버튼으로 허용·거부 (켜면 '허용' 한 번에 작업 폴더 밖 명령도 실행됨)"],
  ["보안", "REMOTE", "등록한 다른 기기(우분투 데스크탑 등)에 ssh로 접속해 작업. 코드 잠금과 채팅 승인이 함께 필요"],
  ["보안", "SANDBOX", "셸 명령을 가둬서 ssh 키·브라우저 프로필을 못 읽게 함 (macOS·Linux·WSL2)"],
];

/** 지금 설정을 설명과 함께 보여주는 글. 비밀값은 가린다. defaults는 .env.example의 값. */
export function describeSettings(env, defaults = {}) {
  const out = [];
  let group = "";
  for (const [g, key, desc, opt] of ITEMS) {
    if (g !== group) {
      out.push("", `[${g}]`);
      group = g;
    }
    const has = env[key] !== undefined && env[key] !== "";
    const shown = opt?.secret ? (has ? mask(env[key]) : "(없음)") : has ? env[key] : defaults[key] ? `${defaults[key]} (기본값)` : "(비어 있음)";
    out.push(`  ${key} = ${shown}`, `      ${desc}`);
  }
  return out.join("\n").trimStart();
}

// ── 묻고 답 받기 ─────────────────────────────────────
/**
 * 한 줄씩 묻는 도구. 터미널이 아니어도(파이프로 답을 넣어도) 동작한다.
 * ask(질문, { hidden })은 답을 돌려주고, 입력이 끝났으면 null을 돌려준다.
 */
export function createAsker(input = process.stdin, output = process.stdout) {
  const rl = readline.createInterface({ input, output, terminal: !!input.isTTY, historySize: 0 }); // 앞에 넣은 토큰이 ↑ 키로 다시 나오지 않게
  const queue = [];
  const waiters = [];
  let closed = false;
  let hidden = false;
  rl.on("line", (line) => (waiters.length ? waiters.shift()(line) : queue.push(line)));
  rl.on("close", () => {
    closed = true;
    while (waiters.length) waiters.shift()(null);
  });
  // 비밀값을 받는 동안에는 친 글자를 화면에 찍지 않는다
  const write = rl._writeToOutput?.bind(rl);
  if (write) rl._writeToOutput = (s) => (hidden && !/[\r\n]/.test(s) ? undefined : write(s));
  return {
    say: (text = "") => output.write(`${text}\n`),
    async ask(question, { hidden: hide = false } = {}) {
      output.write(question);
      hidden = hide && !!input.isTTY;
      const line = queue.length ? queue.shift() : closed ? null : await new Promise((r) => waiters.push(r));
      if (hidden) output.write("\n");
      hidden = false;
      return line === null ? null : line.trim();
    },
    close: () => rl.close(),
  };
}

class Aborted extends Error {}

// ── 설정 도우미 본체 ─────────────────────────────────
/**
 * 물음에 답을 받아 바꿀 항목들을 돌려준다. 저장하지 않기로 했거나 입력이 끊기면 null.
 * io = { say, ask }, current = 지금 .env의 값, defaults = .env.example의 값
 *   quick    꼭 필요한 것(토큰, 쓸 사람, 작업 폴더, 코드 잠금)만 묻고 나머지는 그대로 둔다
 *   discord  토큰을 디스코드에 확인하는 함수 (checkDiscord). 없으면 확인하지 않는다
 *   info     여기에 알아낸 것을 담아 준다 (info.bot = 디스코드가 알려준 봇 정보)
 */
export async function runWizard(
  io,
  current,
  defaults,
  { botDir = BOT_DIR, home = os.homedir(), platform = process.platform, now = () => Date.now(), quick = false, discord = null, info = {} } = {},
) {
  const { say } = io;
  const total = quick ? 4 : 6;
  let stepNo = 0;
  const step = (name) => say(`\n[${++stepNo}/${total}] ${name}`);
  const get = (k) => current[k] ?? "";
  const updates = {};
  const val = (k) => (k in updates ? updates[k] : get(k));
  const ask = async (q, opt) => {
    const a = await io.ask(q, opt);
    if (a === null) throw new Aborted();
    return a;
  };
  /** 답이 맞을 때까지 다시 묻는다. check는 { value } 또는 { error }를 돌려준다. */
  const askUntil = async (q, check, opt) => {
    for (;;) {
      const r = check(await ask(q, opt));
      if (!r.error) return r.value;
      say(`  ⚠ ${r.error}`);
    }
  };
  const askYesNo = (q, fallback) =>
    askUntil(`${q} [${fallback ? "Y/n" : "y/N"}] `, (a) => {
      const r = parseYesNo(a, fallback);
      return r === null ? { error: "y 또는 n으로 답해 주세요." } : { value: r };
    });
  const onOff = (k, fallback) => {
    const v = val(k) || defaults[k] || "";
    return v === "" ? fallback : yes(v);
  };

  try {
    say("Claude Code 디스코드 에이전트 설정");
    say("─────────────────────────────────────");
    say("물음에 답하면 .env 파일을 만들어 드려요.");
    if (quick) say("· 꼭 필요한 네 가지만 물어볼게요. 나머지는 기본값으로 두고, 나중에 다시 실행해서 바꿀 수 있어요.");
    say("· 엔터만 누르면 [ ] 안의 값을 그대로 씁니다.");
    say("· 언제든 Ctrl+C로 그만둘 수 있고, 마지막에 '저장'하기 전에는 아무것도 바뀌지 않아요.");
    say("· 여기서 넣은 값은 이 PC의 .env 파일에만 저장됩니다.");

    // 1. 필수
    step("봇 토큰");
    say("  디스코드 개발자 포털(https://discord.com/developers/applications) → 내 앱 → Bot → Reset Token에서 복사한 값이에요.");
    say("  비밀번호와 같으니 누구에게도 보여주지 마세요. 입력하는 글자는 화면에 보이지 않아요.");
    say("  붙여넣어도 화면에는 아무것도 안 보여요. 한 번만 붙여넣고 엔터를 누르세요 (Ctrl+V가 안 되면 마우스 오른쪽 클릭).");
    const askToken = async (q) => {
      const t = await askUntil(q, (a) => (tokenProblem(a) ? { error: tokenProblem(a) } : { value: a }), { hidden: true });
      // 화면에 안 보이니, 제대로 들어갔는지 길이만 알려준다 (토큰 자체는 보여주지 않음)
      say(`  ✓ 토큰을 받았어요 (${t.length}자).`);
      return t;
    };
    if (get("DISCORD_BOT_TOKEN") && !tokenProblem(get("DISCORD_BOT_TOKEN"))) {
      const keep = await askYesNo(`  이미 토큰이 있어요 (${mask(get("DISCORD_BOT_TOKEN"))}). 그대로 쓸까요?`, true);
      if (!keep) updates.DISCORD_BOT_TOKEN = await askToken("  새 토큰: ");
    } else {
      updates.DISCORD_BOT_TOKEN = await askToken("  토큰: ");
    }
    // 토큰이 맞는지, 봇이 켜질 수 있는 상태인지 디스코드에 미리 물어본다 (켠 뒤에야 알게 되는 흔한 실수 두 가지)
    while (discord) {
      say("  디스코드에 토큰을 확인하고 있어요...");
      const r = await discord(val("DISCORD_BOT_TOKEN"));
      if (r?.status === "bad") {
        say("  ⚠ 디스코드가 이 토큰을 거부했어요. 개발자 포털의 Bot → Reset Token에서 새로 받아 복사해 주세요.");
        updates.DISCORD_BOT_TOKEN = await askToken("  토큰: ");
        continue;
      }
      if (r?.status !== "ok") {
        say("  (디스코드에 연결하지 못해서 토큰이 맞는지는 확인하지 못했어요. 그대로 진행합니다.)");
        break;
      }
      say(`  ✓ 토큰이 맞아요. 봇 이름: ${r.name}`);
      info.bot = r;
      if (r.intent === false) {
        say("  ⚠ Message Content Intent가 꺼져 있어요. 이대로는 봇이 켜지자마자 꺼집니다.");
        say("    개발자 포털 → 내 앱 → Bot → 아래쪽의 'Message Content Intent'를 켜고 Save Changes를 누르세요.");
        if (await askYesNo("  켰으면 다시 확인할까요?", true)) continue;
      }
      if (r.guilds === 0) say("  (봇이 아직 어느 서버에도 들어가 있지 않아요. 저장한 뒤에 초대 주소를 알려 드릴게요.)");
      break;
    }

    step("봇을 쓸 사람");
    say("  내 디스코드 사용자 ID예요. 디스코드 설정 → 고급 → 개발자 모드를 켠 뒤, 내 프로필을 눌러 '사용자 ID 복사'를 하면 나와요.");
    say("  여기 적힌 사람만 봇에게 일을 시킬 수 있어요. 여러 명이면 쉼표로 나눕니다 (한 명만 두길 권해요).");
    updates.ALLOWED_USER_IDS = await askUntil(`  사용자 ID${get("ALLOWED_USER_IDS") ? ` [${get("ALLOWED_USER_IDS")}]` : ""}: `, (a) => parseIds(a || get("ALLOWED_USER_IDS")));

    // 2. 작업 폴더
    step("작업 폴더");
    say("  Claude가 파일을 읽고 고치는 폴더예요. 이 폴더 밖은 건드리지 못해요.");
    say("  봇 폴더와 다른 곳이어야 하고, 홈 폴더 전체는 쓸 수 없어요. 잘 모르겠으면 엔터만 누르세요.");
    const defDir = get("WORKING_DIR") || path.join(home, "claude-workspace");
    updates.WORKING_DIR = await askUntil(`  작업 폴더 [${defDir}]: `, (a) => {
      const dir = path.resolve(expandHome(unquote(a) || defDir, home));
      const stateDir = path.resolve(expandHome(get("STATE_DIR") || botDir, home));
      const problems = workingDirProblems(dir, { botDir, stateDir, envFile: path.join(botDir, ".env"), home });
      return problems.length ? { error: problems[0] } : { value: dir };
    });
    if (!fs.existsSync(updates.WORKING_DIR)) say("  (아직 없는 폴더예요. 저장할 때 만들어 드려요.)");

    if (!quick) {
      say("\n  멘션 없이 봇이 답할 채널이 있으면 그 채널 ID를 넣으세요. 비우면 DM과 멘션(@봇이름)에만 답해요.");
      updates.ALLOWED_CHANNEL_IDS = await askUntil(`  채널 ID${get("ALLOWED_CHANNEL_IDS") ? ` [${get("ALLOWED_CHANNEL_IDS")}] (지우려면 -)` : " (없으면 엔터)"}: `, (a) =>
        a === "-" ? { value: "" } : parseIds(a || get("ALLOWED_CHANNEL_IDS"), { allowEmpty: true }),
      );

      // 3. 알림과 검토
      step("알림과 검토");
      say("  작업 진행 상황: 작업이 길어지면 봇이 먼저 '지금 무엇을 하고 있는지' 새 메시지로 알려줘요.");
      const sec = val("PROGRESS_REPORT_SEC") || defaults.PROGRESS_REPORT_SEC || "120";
      updates.PROGRESS_REPORT_SEC = await askUntil(`  몇 초마다 알릴까요? (0이면 끔, 30 이상) [${sec}]: `, (a) => {
        const n = Number(a || sec);
        return Number.isInteger(n) && (n === 0 || n >= 30) && n <= 3600 ? { value: String(n) } : { error: "0이거나 30~3600 사이의 숫자여야 해요." };
      });
      say("\n  검토: 오너가 작업한 것을 리뷰어가 확인하고, 진전이 멈추면 중재자가 판정해요. 그만큼 사용량이 더 들어요.");
      say("    command = !검토 를 붙였을 때만   always = 항상   off = 안 함");
      const mode = val("REVIEW_MODE") || defaults.REVIEW_MODE || "command";
      updates.REVIEW_MODE = await askUntil(`  검토 방식 [${mode}]: `, (a) => {
        const v = (a || mode).toLowerCase();
        return ["command", "always", "off"].includes(v) ? { value: v } : { error: "command, always, off 중 하나를 넣어 주세요." };
      });
      say("\n  역할별 이름: 오너·리뷰어·중재자의 글을 각자의 이름으로 올려요. 서버에서 봇에 '웹후크 관리' 권한을 줘야 하고, DM에서는 동작하지 않아요.");
      updates.PERSONAS = String(await askYesNo("  역할별 이름을 켤까요?", onOff("PERSONAS", false)));
    }

    // 4. 코드 잠금
    step("인증 앱 코드 잠금 (강력 권장)");
    say("  켜 두면 평시엔 명령어가 그대로 실행되고, 계정이 도용됐을 때 !잠금 한 번으로 명령어·작업·예약을 즉흥 정지시킬 수 있어요.");
    say("  !잠금으로 건 잠금은 디스코드에서 !잠금해제 123456 처럼 휴대폰 인증 앱의 코드로만 풀립니다. (재시작해도 잠긴 채로 유지)");
    if (get("TOTP_SECRET")) {
      const keep = await askYesNo(`  이미 켜져 있어요 (${mask(get("TOTP_SECRET"))}). 그대로 둘까요?`, true);
      if (!keep) {
        const off = await askYesNo("  코드 잠금을 끌까요? (n을 고르면 새 비밀값으로 다시 만들어요)", false);
        if (off) updates.TOTP_SECRET = "";
        else await setupTotp();
      }
    } else if (await askYesNo("  지금 켤까요?", true)) {
      await setupTotp();
    } else {
      say("  나중에 켜려면 npm run setup 을 다시 실행하세요.");
    }

    async function setupTotp() {
      const secret = generateSecret();
      say("\n  1) 휴대폰 인증 앱(Google Authenticator, Microsoft Authenticator 등)을 열고 '설정 키 입력'(수동 입력)을 고르세요.");
      say("  2) 아래 값을 넣으세요. 이 키는 비밀번호와 같으니 사진을 찍거나 어디에 올리지 마세요.");
      say("       계정 이름: claude-discord-bot");
      say(`       키: ${secret}`);
      say("       종류: 시간 기준");
      say(`     (QR 코드로 등록하려면 이 주소를 '오프라인' QR 생성기에 넣으세요: ${otpauthUri(secret)})`);
      for (let i = 0; i < 3; i++) {
        const code = await ask("  3) 인증 앱에 보이는 6자리 코드를 넣어 등록을 확인하세요: ");
        if (verifyTotp(secret, code.replace(/\s/g, ""), now()) >= 0) { // 틀리면 -1
          say("  ✓ 확인됐어요. 코드 잠금을 켭니다.");
          updates.TOTP_SECRET = secret;
          return;
        }
        say("  ⚠ 코드가 맞지 않아요. 휴대폰 시간이 자동으로 맞춰져 있는지 보고, 새로 바뀐 코드를 넣어 보세요.");
      }
      say("  확인하지 못해서 코드 잠금은 켜지 않았어요 (잠겨서 못 쓰게 되는 일을 막기 위해서예요). 나중에 다시 시도하세요.");
    }

    // 5. 명령 승인과 다른 기기
    const totpOn = !!val("TOTP_SECRET");
    if (!quick) {
      step("명령 승인과 다른 기기");
      say("  채팅 승인: 허용 목록에 없는 명령이 필요할 때 디스코드에 [허용] [거부] 버튼으로 물어봐요.");
      say("  ⚠ 켜면 '허용' 한 번에 작업 폴더 밖을 건드리는 명령도 이 PC에서 실행돼요. 꺼 두면 그런 명령은 그냥 거부돼요.");
      if (!totpOn) say("  ⚠ 코드 잠금이 꺼져 있어서, 디스코드 계정이 도용되면 그 사람이 직접 '허용'을 누를 수 있어요.");
      updates.APPROVALS = String(await askYesNo("  채팅 승인을 켤까요?", onOff("APPROVALS", false)));

      say("\n  다른 기기 관리: 등록해 둔 다른 기기(우분투 데스크탑 등)에 봇이 ssh로 접속해 일해요. 명령마다 승인을 받아요.");
      if (totpOn && yes(updates.APPROVALS)) {
        if (yes(val("SANDBOX"))) {
          say("  샌드박스(SANDBOX=true)가 켜져 있어서 함께 쓸 수 없어요. 건너뜁니다.");
          updates.REMOTE = "false";
        } else {
          updates.REMOTE = String(await askYesNo("  다른 기기 관리를 켤까요?", onOff("REMOTE", false)));
        }
      } else {
        say("  이 기능은 코드 잠금과 채팅 승인이 둘 다 켜져 있어야 쓸 수 있어서, 지금은 꺼 둡니다.");
        updates.REMOTE = "false";
      }
    } else if (yes(val("REMOTE")) && !totpOn) {
      // 간단 설정에서 코드 잠금을 껐는데 다른 기기 관리가 켜져 있으면 봇이 켜지지 않는다
      say("\n  다른 기기 관리는 코드 잠금이 켜져 있어야 쓸 수 있어서 함께 끕니다.");
      updates.REMOTE = "false";
    }

    // 요약
    say("\n─────────────────────────────────────");
    say("이렇게 저장할게요:");
    const row = (k, v) => say(`  ${k.padEnd(20)} ${v}`);
    row("봇 토큰", mask(val("DISCORD_BOT_TOKEN")));
    row("쓸 수 있는 사람", val("ALLOWED_USER_IDS"));
    row("작업 폴더", val("WORKING_DIR"));
    if (!quick) {
      row("멘션 없이 답할 채널", val("ALLOWED_CHANNEL_IDS") || "(없음: DM과 멘션만)");
      row("작업 진행 상황 알림", val("PROGRESS_REPORT_SEC") === "0" ? "끔" : `${val("PROGRESS_REPORT_SEC")}초마다`);
      row("검토", val("REVIEW_MODE"));
      row("역할별 이름", yes(val("PERSONAS")) ? "켬" : "끔");
    }
    row("인증 앱 코드 잠금", totpOn ? "켬" : "끔  ← 켜길 권해요");
    if (!quick) {
      row("채팅 승인", yes(val("APPROVALS")) ? "켬" : "끔");
      row("다른 기기 관리", yes(val("REMOTE")) ? "켬" : "끔");
    } else {
      say("  (알림 간격, 검토 방식, 역할별 이름, 채팅 승인 같은 나머지 항목은 건드리지 않아요. 바꾸려면 설정 도우미를 다시 실행하세요.)");
    }
    if (platform === "win32") say("  (윈도우에서는 .env 파일 권한을 자동으로 좁히지 못해요. 이 PC의 계정을 다른 사람과 같이 쓰지 마세요.)");
    if (!(await askYesNo("\n저장할까요?", true))) {
      say("저장하지 않았어요. 아무것도 바뀌지 않았습니다.");
      return null;
    }
    return updates;
  } catch (e) {
    if (e instanceof Aborted) {
      say("\n입력이 끝나서 그만둡니다. 아무것도 바뀌지 않았어요.");
      return null;
    }
    throw e;
  }
}

/** 설정을 파일에 쓴다. 이전 .env는 .env.bak으로 남긴다. 쓴 파일 경로를 돌려준다. */
export function saveEnv(botDir, updates) {
  const envFile = path.join(botDir, ".env");
  const example = path.join(botDir, ".env.example");
  const had = fs.existsSync(envFile);
  const base = had ? fs.readFileSync(envFile, "utf8") : fs.existsSync(example) ? fs.readFileSync(example, "utf8") : "";
  if (had) {
    fs.copyFileSync(envFile, path.join(botDir, ".env.bak"));
    tightenFiles([path.join(botDir, ".env.bak")]);
  }
  const tmp = `${envFile}.tmp`;
  fs.writeFileSync(tmp, applyEnv(base, updates), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, envFile);
  tightenFiles([envFile]);
  return envFile;
}

async function main() {
  const envFile = path.join(BOT_DIR, ".env");
  const exampleFile = path.join(BOT_DIR, ".env.example");
  const current = fs.existsSync(envFile) ? readEnv(fs.readFileSync(envFile, "utf8")) : {};
  const defaults = fs.existsSync(exampleFile) ? readEnv(fs.readFileSync(exampleFile, "utf8")) : {};

  const args = process.argv.slice(2);
  if (args.includes("--show")) {
    console.log(fs.existsSync(envFile) ? `지금 설정 (${envFile})\n` : "아직 .env가 없어요. npm run setup 으로 만들 수 있어요. 아래는 기본값입니다.\n");
    console.log(describeSettings(current, defaults));
    console.log("\n바꾸려면: npm run setup    모든 항목과 기본값: .env.example    자세한 설명: docs/settings.md");
    return;
  }

  // 처음이면 꼭 필요한 것만 묻는다. 다시 실행하면 모든 항목을 지금 값과 함께 묻는다.
  const quick = args.includes("--quick") || (!args.includes("--full") && !fs.existsSync(envFile));
  // 설치 도우미(manage의 "설치·설정 도우미")가 불렀을 때: 켜는 일까지 도우미가 이어서 하므로 다음 순서를 안내하지 않는다
  const fromHelper = args.includes("--no-next");
  const io = createAsker();
  try {
    const info = {};
    const updates = await runWizard(io, current, defaults, { quick, discord: checkDiscord, info });
    if (!updates) {
      if (fromHelper) process.exitCode = 3; // 저장하지 않았다고 도우미에게 알림
      return;
    }
    const file = saveEnv(BOT_DIR, updates);
    io.say(`\n✓ 저장했어요: ${file}`);
    if (fs.existsSync(path.join(BOT_DIR, ".env.bak"))) io.say("  이전 설정은 .env.bak에 남겨 두었어요 (토큰이 들어 있으니 필요 없으면 지우세요).");
    await prepareWorkingDir(updates.WORKING_DIR, io);

    if (info.bot?.guilds === 0) {
      io.say("\n봇을 내 서버에 초대하세요 (아직 어느 서버에도 들어가 있지 않아요)");
      io.say("  아래 주소를 브라우저 주소창에 붙여 넣고, 서버를 고른 뒤 '승인'을 누르면 됩니다.");
      io.say(`    ${inviteUrl(info.bot.id, { personas: yes(updates.PERSONAS ?? current.PERSONAS) })}`);
      io.say("  봇과 같은 서버에 있어야 봇에게 DM도 보낼 수 있어요.");
    }
    if (fromHelper) return;

    const totp = "TOTP_SECRET" in updates ? updates.TOTP_SECRET : current.TOTP_SECRET;
    io.say("\n다음 순서");
    io.say(
      process.platform === "win32"
        ? "  1) 봇 켜기: 봇 폴더의 manage.bat을 더블클릭 → 1. 켜기  (이미 켜져 있으면 3. 다시 켜기)"
        : "  1) 봇 켜기: ./manage.sh start  (이미 켜져 있으면 ./manage.sh restart)",
    );
    io.say("     로그에 '로그인: 봇이름'이 보이면 성공이에요.");
    io.say("  2) 디스코드에서 봇에게 DM으로 !도움말");
    if (totp) io.say("  3) !잠금해제 123456    인증 앱 코드로 잠금 풀기");
    if (yes(updates.REMOTE)) io.say("  4) !기기 추가 이름 사용자@주소    관리할 기기 등록 (먼저 docs/remote-access.md의 ssh 키 등록을 하세요)");
    io.say("\n지금 설정 보기: npm run setup -- --show    다시 바꾸기: npm run setup");
  } finally {
    io.close();
  }
}

/** 이 파일을 직접 실행했는지. 봇 폴더를 링크(심볼릭 링크·정션)로 열었을 때도 알아보도록 실제 경로로 비교한다. */
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  requireNode(); // 오래된 Node.js에서는 .env를 읽고 쓰는 기능이 없다
  main().catch((e) => {
    console.error(`[오류] ${e?.message || e}`);
    process.exit(1);
  });
}
