/**
 * 보안 보조 기능 (디스코드·Claude Code 없이 시험할 수 있게 분리)
 *
 * - TOTP(인증 앱 6자리 코드): 디스코드 계정이 털려도 코드 없이는 봇을 못 쓰게 함
 * - 비밀값 가리기: 디스코드에 올리는 글에서 토큰·키를 가림
 * - 작업 폴더 위치 검사: Claude가 봇 설정이나 홈 폴더 전체에 손대지 못하게 함
 * - 샌드박스 설정 만들기
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// ── TOTP (RFC 6238) ───────────────────────────────────
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = str.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error(`TOTP 비밀값에 쓸 수 없는 글자가 있습니다: '${ch}'`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateSecret(bytes = 20) {
  return base32Encode(randomBytes(bytes));
}

/** 특정 시간 칸(counter)의 6자리 코드 */
export function totpAt(secretB32, counter, digits = 6) {
  const key = base32Decode(secretB32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpCounter = (now = Date.now(), step = 30) => Math.floor(now / 1000 / step);

/**
 * 코드가 맞으면 그 시간 칸(counter)을, 틀리면 -1을 돌려준다.
 * 휴대폰 시계가 조금 어긋나도 되게 앞뒤 한 칸(±30초)까지 받아준다.
 */
export function verifyTotp(secretB32, code, now = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(String(code))) return -1;
  const c = totpCounter(now);
  const given = Buffer.from(String(code));
  let found = -1;
  for (let d = -window; d <= window; d++) {
    // 시간 차이로 코드를 알아내지 못하게 상수 시간으로 비교
    if (timingSafeEqual(Buffer.from(totpAt(secretB32, c + d)), given) && found < 0) found = c + d;
  }
  return found;
}

export function otpauthUri(secretB32, account = "claude-discord-bot", issuer = "ClaudeDiscordBot") {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/**
 * 사용자별 잠금 상태.
 * - 평시에는 잠그지 않는다: 명령어·작업은 코드 없이 바로 실행된다 (재시작해도 그렇다).
 * - !lock(응급 브레이크)만 잠긴 상태로 만든다: 하던 작업·대기열·예약을 멈추고 명령을 막으며,
 *   코드로 !unlock 해야 풀린다. 이 상태는 lock.json에 남아 재시작해도 유지된다.
 * - UnlockGate 안의 풀린 세션(until)은 메모리에만 두고, 코드는 한 번만 쓸 수 있게 한다(가로챈 코드 재사용 방지).
 * - 연속으로 틀리면 잠시 시도를 막음(무작위 대입 방지).
 */
export class UnlockGate {
  constructor({
    secret,
    unlockMs = 4 * 3600_000,
    maxFails = 5,
    lockoutMs = 15 * 60_000,
    maxLockoutMs = 24 * 3600_000,
    now = () => Date.now(),
    state = null,
    onChange = null,
  }) {
    this.secret = secret;
    this.unlockMs = unlockMs;
    this.maxFails = maxFails;
    this.lockoutMs = lockoutMs;
    this.maxLockoutMs = maxLockoutMs;
    this.now = now;
    this.onChange = typeof onChange === "function" ? onChange : null;
    this.until = new Map(); // userId → 풀린 상태가 끝나는 시각 (재시작하면 다시 잠김)
    this.fails = new Map(); // userId → { n, blockedUntil, strikes }
    this.usedCounter = -1; // 마지막으로 쓴 코드의 시간 칸 (모든 사용자 공통)
    this.manual = false; // !lock으로 사람이 잠갔는지 (응급 브레이크). 재시작하면 lock.json에서 이어 간다.
    this.importState(state);
  }

  /** 재시작해도 이어 가야 하는 인증 상태(재사용 방지 카운터·실패/잠금 기록)만 꺼낸다. 풀린 세션은 저장하지 않는다. */
  exportState() {
    const fails = [];
    for (const [userId, f] of this.fails) {
      fails.push([
        String(userId),
        {
          n: Math.max(0, Math.floor(Number(f.n) || 0)),
          blockedUntil: Math.max(0, Math.floor(Number(f.blockedUntil) || 0)),
          strikes: Math.max(0, Math.floor(Number(f.strikes) || 0)),
        },
      ]);
    }
    return { version: 1, usedCounter: this.usedCounter, fails };
  }

  /** 저장해 둔 인증 상태를 읽는다. 모양이 틀린 값은 무시한다 (깨진 상태 파일로 잠기지 않게). */
  importState(state) {
    if (!state || typeof state !== "object" || Array.isArray(state)) return;
    const used = Number(state.usedCounter);
    if (Number.isInteger(used) && used >= -1) this.usedCounter = used;
    if (!Array.isArray(state.fails)) return;
    for (const entry of state.fails.slice(0, 100)) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const userId = typeof entry[0] === "string" ? entry[0].slice(0, 100) : "";
      const f = entry[1];
      if (!userId || !f || typeof f !== "object") continue;
      this.fails.set(userId, {
        n: Math.max(0, Math.floor(Number(f.n) || 0)),
        blockedUntil: Math.max(0, Math.floor(Number(f.blockedUntil) || 0)),
        strikes: Math.max(0, Math.floor(Number(f.strikes) || 0)),
      });
    }
  }

  changed() {
    if (this.onChange) this.onChange();
  }

  get enabled() {
    return Boolean(this.secret);
  }

  /** 지금 명령을 막을지: !lock으로 사람이 잠갔을 때만 true (평시·재시작 뒤에는 false). */
  get lockedManually() {
    return this.enabled && this.manual;
  }

  isUnlocked(userId) {
    if (!this.enabled) return true;
    return (this.until.get(userId) || 0) > this.now();
  }

  remainingMs(userId) {
    return Math.max(0, (this.until.get(userId) || 0) - this.now());
  }

  lock(userId) {
    this.until.delete(userId);
  }

  lockAll() {
    this.until.clear();
    this.manual = true; // !lock: 응급 브레이크를 켠다 (코드로 풀 때까지 명령을 막는다)
  }

  /**
   * 코드를 확인한다. 결과: { ok, reason?, retryMs? }
   * reason: "blocked" (시도 제한 중) | "invalid" (틀림) | "reused" (이미 쓴 코드)
   */
  check(userId, code) {
    const t = this.now();
    const f = this.fails.get(userId) || { n: 0, blockedUntil: 0, strikes: 0 };
    if (f.blockedUntil > t) return { ok: false, reason: "blocked", retryMs: f.blockedUntil - t };

    const counter = verifyTotp(this.secret, code, t);
    if (counter < 0 || counter <= this.usedCounter) {
      f.n += 1;
      if (f.n >= this.maxFails) {
        // 막힐 때마다 막는 시간을 두 배로 늘린다 (15분 → 30분 → 1시간 … 최대 24시간)
        f.blockedUntil = t + Math.min(this.lockoutMs * 2 ** f.strikes, this.maxLockoutMs);
        f.strikes += 1;
        f.n = 0;
      }
      this.fails.set(userId, f);
      this.changed();
      return { ok: false, reason: counter < 0 ? "invalid" : "reused" };
    }
    this.usedCounter = counter;
    this.fails.delete(userId);
    this.changed();
    return { ok: true };
  }

  unlock(userId, code) {
    const r = this.check(userId, code);
    if (r.ok) {
      this.until.set(userId, this.now() + this.unlockMs);
      this.manual = false; // !lock으로 잠갔다면 코드가 맞은 만큼만 푼다 (다른 사용자 것은 건드리지 않음)
    }
    return r;
  }
}

// ── 비밀값 가리기 ─────────────────────────────────────
// 오탐이 적은, 모양이 분명한 것만 가린다.
const SECRET_PATTERNS = [
  ["디스코드 웹훅", /https?:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/g],
  ["디스코드 토큰", /\b[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}\b/g],
  ["Anthropic 키", /\bsk-ant-[A-Za-z\d_-]{20,}/g],
  ["OpenAI 키", /\bsk-(?:proj-|svcacct-)?[A-Za-z\d_-]{32,}/g],
  ["GitHub 토큰", /\b(?:gh[pousr]_[A-Za-z\d]{36,}|github_pat_[A-Za-z\d_]{40,})\b/g],
  ["AWS 키", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["Google 키", /\bAIza[\w-]{35}\b/g],
  ["Slack 토큰", /\bxox[abprs]-[A-Za-z\d-]{10,}/g],
  ["텔레그램 봇 토큰", /\b\d{8,10}:AA[\w-]{33}\b/g],
  ["베어러 토큰", /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi],
  ["Stripe 키", /\b(?:sk|rk)_(?:live|test)_[A-Za-z\d]{16,}\b/g],
  ["Stripe 웹훅", /\bwhsec_[A-Za-z\d]{24,}\b/g],
  ["개인 키", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
];

// ── 감사 로그 무결성 (HMAC-SHA256 체인) ───────────────
// audit.log는 한 줄마다 앞 줄의 체인 값과 함께 HMAC으로 이어서, 중간 줄을 고치거나 지우면 체인이 끊어진다.
// 열쇠(audit.key)는 STATE_DIR에만 두며 샌드박스가 STATE_DIR 읽기를 막으므로 에이전트가 위조하기 어렵다.
export const AUDIT_CHAIN_GENESIS = "0".repeat(64);

export function auditLinesOf(text) {
  const raw = String(text ?? "").split("\n");
  if (raw.length && raw[raw.length - 1] === "") raw.pop();
  return raw.map((line) => line.replace(/\r$/, ""));
}

export function auditChainStep(prev, line, key) {
  return createHmac("sha256", key).update(`${prev}\n${line}`).digest("hex");
}

export function auditChainOf(lines, key, { start = AUDIT_CHAIN_GENESIS } = {}) {
  let head = String(start);
  let count = 0;
  for (const line of lines) {
    head = auditChainStep(head, line, key);
    count += 1;
  }
  return { head, count };
}

export function verifyAuditSeal(lines, key, seal) {
  const actual = auditChainOf(lines, key);
  const sealed = Boolean(seal) && typeof seal === "object" && Number.isInteger(Number(seal.count)) && typeof seal.head === "string";
  return {
    ok: sealed && Number(seal.count) === actual.count && seal.head === actual.head,
    sealed,
    head: actual.head,
    count: actual.count,
  };
}

/** 글에서 비밀값을 [가림: 종류]로 바꾼다. 문자열이 아니면 그대로 돌려준다. */
export function redactSecrets(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const [label, re] of SECRET_PATTERNS) out = out.replace(re, `[가림: ${label}]`);
  return out;
}

// ── 작업 폴더 위치 검사 ───────────────────────────────
// 심볼릭 링크(윈도우 정션 포함)를 따라간 실제 경로로 비교한다. 아직 없는 경로는 있는 부분까지만 따라간다.
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}
const norm = (p) => {
  const r = realish(p);
  // 윈도우와 macOS 기본 디스크는 대소문자를 구분하지 않는다
  return process.platform === "win32" || process.platform === "darwin" ? r.toLowerCase() : r;
};

/** a가 b와 같거나 b 안에 있으면 true */
export function isInside(a, b) {
  const A = norm(a);
  const B = norm(b);
  if (A === B) return true;
  const rel = path.relative(B, A);
  return Boolean(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Claude가 작업하는 폴더가 위험한 곳이면 문제 목록을 돌려준다 (없으면 빈 배열).
 * - 홈 폴더나 드라이브 맨 위: ~/.ssh, 브라우저, 디스코드 토큰까지 Claude가 닿을 수 있음
 * - 봇 폴더나 상태 폴더를 품고 있음: 봇 토큰(.env), 세션·로그를 읽거나 고칠 수 있음
 */
export function workingDirProblems(workDir, { botDir, stateDir, envFile, home = os.homedir() }) {
  const problems = [];
  const w = norm(workDir);
  if (path.parse(w).root === w) problems.push("드라이브나 파일 시스템의 맨 위 폴더입니다");
  if (isInside(home, workDir)) problems.push("홈 폴더이거나 홈 폴더를 품고 있습니다 (~/.ssh, 브라우저·디스코드 로그인 정보까지 닿을 수 있음)");
  if (botDir && isInside(botDir, workDir)) problems.push("봇 폴더를 품고 있습니다 (봇 토큰이 든 .env와 봇 코드를 Claude가 고칠 수 있음)");
  else if (botDir && isInside(workDir, botDir)) problems.push("봇 폴더 안에 있습니다 (바로 위의 .env와 봇 코드에 셸 명령으로 닿을 수 있음)");
  if (stateDir && isInside(stateDir, workDir)) problems.push("STATE_DIR을 품고 있습니다 (세션·예약·로그를 Claude가 고칠 수 있음)");
  if (envFile && isInside(envFile, workDir)) problems.push(".env 파일이 작업 폴더 안에 있습니다");
  return problems;
}

// ── 샌드박스 설정 ─────────────────────────────────────
// 셸 명령이 읽지 못하게 막을 곳: 로그인 정보·키·브라우저·디스코드
export const SANDBOX_DENY_READ = [
  "~/.ssh",
  "~/.aws",
  "~/.gnupg",
  "~/.config/gh",
  "~/.config/discord",
  "~/.config/google-chrome",
  "~/.config/chromium",
  "~/.config/BraveSoftware",
  "~/.config/microsoft-edge",
  "~/.mozilla",
  // 우분투의 기본 파이어폭스처럼 snap으로 설치한 것
  "~/snap/firefox",
  "~/snap/chromium",
  "~/snap/discord",
  // macOS
  "~/Library/Application Support/discord",
  "~/Library/Application Support/Google/Chrome",
  "~/Library/Application Support/Chromium",
  "~/Library/Application Support/BraveSoftware",
  "~/Library/Application Support/Microsoft Edge",
  "~/Library/Application Support/Firefox",
  "~/Library/Safari",
  "~/Library/Cookies",
  "~/.docker",
  "~/.kube",
  "~/.npmrc",
  "~/.netrc",
  "~/.git-credentials",
  "~/.claude/.credentials.json",
];

/** claude --settings 에 넘길 샌드박스 설정 */
export function sandboxSettings({ allowedDomains = [], denyRead = [] } = {}) {
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true, // 샌드박스를 못 켜면 샌드박스 없이 돌리지 말고 멈춤
      allowUnsandboxedCommands: false, // 실패한 명령을 샌드박스 밖에서 다시 시도하지 않음
      network: { allowedDomains, strictAllowlist: true },
      filesystem: { denyRead: [...SANDBOX_DENY_READ, ...denyRead] },
    },
  };
}

// ── 파일 권한 ────────────────────────────────────────
/**
 * 비밀값이 든 파일을 PC의 다른 사용자가 읽지 못하게 '나만 읽고 쓰기'(600)로 좁힌다.
 * 윈도우는 권한 방식이 달라 건드리지 않는다. 파일이 없거나 바꿀 수 없으면 조용히 넘어간다.
 * 돌려주는 값: 권한을 좁힌 파일 목록.
 */
export function tightenFiles(files, { platform = process.platform } = {}) {
  if (platform === "win32") return [];
  const fixed = [];
  for (const f of files) {
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || (st.mode & 0o077) === 0) continue;
      fs.chmodSync(f, 0o600);
      fixed.push(f);
    } catch {
      /* 없는 파일이거나 내 소유가 아님 */
    }
  }
  return fixed;
}

/** 파일을 다른 사용자가 읽을 수 있는지. 확인할 수 없거나 윈도우면 null. */
export function isLooseFile(file, { platform = process.platform } = {}) {
  if (platform === "win32") return null;
  try {
    return (fs.statSync(file).mode & 0o077) !== 0;
  } catch {
    return null;
  }
}

// ── 보안 점검 ────────────────────────────────────────
/**
 * 감사 로그에서 최근 기간의 수상한 일을 센다.
 * lines: 로그 줄들, sinceMs: 이 시각 이후만.
 */
export function countAlerts(lines, sinceMs) {
  const kinds = [
    ["stranger", /\[WARNING\] 거부(?:\(슬래시\))?: user=/], // 허용되지 않은 사람이 봇에 말을 걺
    ["unlockFail", /잠금 해제 실패\(/],
    ["lockedRequest", /잠긴 상태에서 요청 거부/],
    ["approvalFail", /승인 버튼 거부|승인 코드 실패\(/],
  ];
  const out = { stranger: 0, unlockFail: 0, lockedRequest: 0, approvalFail: 0 };
  for (const line of lines) {
    const t = Date.parse(line.slice(0, 24));
    if (!Number.isFinite(t) || t < sinceMs) continue;
    // 사용자가 보낸 글이 그대로 실린 줄(요청 기록)은 세지 않는다. 글 내용으로 숫자를 부풀릴 수 없게.
    if (/^\S+ \[INFO\] (요청|예약 실행|완료):/.test(line)) continue;
    for (const [k, re] of kinds) if (re.test(line)) out[k] += 1;
  }
  return out;
}

// ── 하위 프로세스에 넘기는 환경변수 ──────────────────
// 봇의 비밀값. 봇이 실행하는 어떤 프로그램(Claude Code, git, ssh 등)에도 넘기지 않는다.
const SECRET_ENV = ["DISCORD_BOT_TOKEN", "TOTP_SECRET", "BACKUP_PASSWORD", "BACKUP_S3_ACCESS_KEY", "BACKUP_S3_SECRET_KEY"];
// 있으면 구독 대신 API로 과금되므로 Claude Code에는 넘기지 않는다.
const API_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/** 하위 프로세스에 넘길 환경변수. 비밀값을 뺀 복사본을 돌려준다. */
export function childEnv(base = process.env, { forClaude = false, extra = {} } = {}) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    const up = k.toUpperCase(); // 윈도우는 환경변수 이름의 대소문자를 가리지 않는다
    if (SECRET_ENV.includes(up) || (forClaude && API_ENV.includes(up))) delete env[k];
  }
  return { ...env, ...extra };
}

// ── git을 안전하게 실행하기 ──────────────────────────
// 작업 폴더의 .git/config에 이런 항목이 있으면, git status·diff만 해도 거기 적힌 프로그램이 실행된다.
// 작업 폴더는 Claude가 고칠 수 있는 곳이므로, 봇은 이런 설정이 있는 저장소에서는 git을 돌리지 않는다.
const GIT_EXEC_KEY =
  /^(core\.(fsmonitor|hookspath|sshcommand|gitproxy|pager|editor|askpass|alternaterefscommand|worktree)|diff\.external|diff\..+\.(command|textconv)|filter\..+\.(clean|smudge|process)|merge\..+\.driver|include\.path|includeif\..+\.path|alias\..+|pager\..+|credential\..*helper|gpg\..*program|uploadpack\.packobjectshook|extensions\.worktreeconfig)$/;

/**
 * `git config --local --list -z`의 출력에서, 프로그램을 실행시킬 수 있는 항목의 이름들을 돌려준다.
 * (core.fsmonitor는 true/false면 git에 내장된 기능이라 괜찮다.)
 */
export function unsafeGitConfig(listOutput) {
  const bad = [];
  for (const entry of String(listOutput ?? "").split("\0")) {
    if (!entry) continue;
    const nl = entry.indexOf("\n");
    const key = (nl < 0 ? entry : entry.slice(0, nl)).toLowerCase();
    const value = nl < 0 ? "" : entry.slice(nl + 1).trim().toLowerCase();
    if (!GIT_EXEC_KEY.test(key)) continue;
    if (key === "core.fsmonitor" && ["true", "false", "0", "1", "yes", "no", "on", "off", ""].includes(value)) continue;
    bad.push(key);
  }
  return [...new Set(bad)];
}

// 윈도우의 git은 node가 알려주는 빈 장치 이름(\\\\.\\nul)을 읽지 못하고("Invalid argument") NUL만 받는다.
// (깃허브의 윈도우 PC, git 2.56에서 확인)
export const gitDevNull = (platform = process.platform) => (platform === "win32" ? "NUL" : os.devNull);

/**
 * 내 git 설정 가운데 봇의 git에도 옮겨 줄 것: 줄바꿈 처리(core.autocrlf, core.eol)뿐이다.
 * 윈도우용 git은 기본이 autocrlf=true라서 파일이 디스크에는 CRLF, 저장소에는 LF로 들어 있다.
 * 이 설정 없이 git을 돌리면 한 줄만 고쳐도 파일 전체가 바뀐 것으로 나와, 리뷰어·중재자가 받는 변경 내용이 쓸모없어진다.
 * 돌려주는 값: 설정 파일에 적을 글 (옮길 것이 없으면 "").
 */
export function gitLineEndingConfig({ autocrlf = "", eol = "" } = {}) {
  const a = String(autocrlf ?? "").trim().toLowerCase();
  const e = String(eol ?? "").trim().toLowerCase();
  const lines = [];
  if (["true", "false", "input"].includes(a)) lines.push(`\tautocrlf = ${a}`);
  if (["lf", "crlf", "native"].includes(e)) lines.push(`\teol = ${e}`);
  return lines.length ? `[core]\n${lines.join("\n")}\n` : "";
}

/**
 * 봇이 git을 돌릴 때 붙이는 옵션과 환경변수: 내 전역 설정·훅·외부 프로그램을 쓰지 않게 한다.
 * globalConfig를 주면 전역 설정 자리에 그 파일을 쓴다 (gitLineEndingConfig로 만든, 줄바꿈 설정만 든 파일).
 */
export function gitSafety(devNull = gitDevNull(), { globalConfig = devNull } = {}) {
  return {
    args: ["-c", "core.fsmonitor=false", "-c", `core.hooksPath=${devNull}`, "-c", "core.pager=cat", "-c", "protocol.ext.allow=never"],
    env: {
      GIT_CONFIG_GLOBAL: globalConfig, // 내 전역 설정(~/.gitconfig)을 읽지 않음
      GIT_CONFIG_SYSTEM: devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_OPTIONAL_LOCKS: "0", // 조회만 하므로 인덱스를 고쳐 쓰지 않음 (훅이 돌 계기를 없앰)
      GIT_TERMINAL_PROMPT: "0",
      GIT_PAGER: "cat",
      GIT_EXTERNAL_DIFF: "",
    },
  };
}

// ── CLAUDE_EXTRA_ARGS 검사 ───────────────────────────
// 봇이 걸어 둔 권한 제한을 풀어 버리는 옵션은 추가 인자로 넣을 수 없다.
const FORBIDDEN_ARGS = [
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--permission-mode", "--permission-prompts",
  "--permission-prompt-tool", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools",
  "--add-dir", "--settings", "--setting-sources", "--resume", "--continue", "-c", "-r", "--input-format", "--output-format",
  "--append-system-prompt", "--system-prompt", "--max-turns", "--model", "-p", "--print",
];

/** CLAUDE_EXTRA_ARGS에 넣을 수 없는 옵션들을 돌려준다. */
export function forbiddenExtraArgs(args) {
  const bad = [];
  for (const a of args || []) {
    const name = String(a).split("=")[0];
    if (FORBIDDEN_ARGS.includes(name)) bad.push(name);
  }
  return [...new Set(bad)];
}
