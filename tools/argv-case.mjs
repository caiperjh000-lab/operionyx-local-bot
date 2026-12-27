// 지금 동작 고정 시험의 도우미.
// 봇(bot.js)을 따로 띄운 프로세스에서 돌려, 지금의 동작을 기준 파일(test/fixtures/*-golden.json)과 견줄 수 있는 꼴로 찍어 낸다.
//   - 실행 인자 · 표준 입력 · 환경변수 이름: 가짜 Claude(tools/fake-claude-script.cjs)가 남긴 호출 기록에서 읽는다
//   - 화면(카드) · 실패 문구: 봇이 올리려던 것을 그대로 받아 적는다
// 실제 Claude와 디스코드는 쓰지 않는다. 봇 코드는 고치지 않고, 봇이 밖으로 내놓은 함수(handleMessage, runScheduled 등)만 부른다.
//
// 봇을 돌리는 프로세스에는 환경변수를 처음부터 새로 지어 준다 (이 PC나 자동 확인 기계의 환경이 결과에 섞이지 않게):
//   작업 폴더 · 상태 폴더 · 홈 폴더 · 임시 폴더는 모두 한 번 쓰고 지우는 임시 폴더 아래에 두고,
//   PATH에는 git이 없다 ('git 작업 폴더' 경우 하나에만 git을 넣는다).
// 봇 폴더에 .env가 있으면 그 설정이 결과에 섞여 들므로 돌리지 않는다.
//
// 쓰는 법
//   node tools/argv-case.mjs --record argv|behavior [--write]   지금의 동작을 기준 파일 꼴로 찍는다 (--write: 기준 파일에 쓴다)
//   node tools/argv-case.mjs --child <일감 파일>                 (이 도구가 스스로 쓴다) 봇을 불러 일감을 돌리고 결과를 파일로 남긴다
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { findOnPath, withoutGitLocation } from "./check-tests-lib.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), "..");
const FIXTURES = path.join(ROOT, "test", "fixtures");
const WIN = process.platform === "win32";

const TEST_TOKEN = "test-token"; // 봇을 돌리는 프로세스는 이 값일 때만 일한다 (진짜 토큰으로는 돌지 않는다)
const FAKE_SESSION = "fake-session"; // 가짜 Claude가 돌려주는 대화 번호
const TEXT_PREFIX = "글/"; // 긴 인자를 모아 둔 경우 이름의 머리
const LONG_TEXT = 120; // 이보다 긴 인자는 { "글": 이름 }으로 적고 내용은 글 표에 둔다
const TEXT_KINDS = { "--append-system-prompt": "보고 지침", "--disallowedTools": "금지 규칙", "--settings": "샌드박스 설정" };

// ── 고정하는 경우들 ───────────────────────────────────

/** 여섯 역할 */
export const ROLES = ["오너", "예약", "요약", "리뷰어", "중재자", "최종 수정 확인"];
const FAKE_ROLE = { owner: "오너", review: "리뷰어", arbiter: "중재자", verify: "최종 수정 확인" }; // 가짜 Claude가 지시문의 첫머리로 알아낸 역할

/** 검토 흐름이 끝나는 모든 결과 코드 (bot.js의 OUTCOMES) */
export const OUTCOME_CODES = [
  "approved", "accepted", "fixed", "escalated", "no_ruling", "no_arbiter", "not_fixed", "fix_failed", "unverified", "unchecked",
  "owner_failed", "review_failed", "cancelled",
];

/** 요청 글에 심어 두는 표식. 표준 입력에만 있어야 하고, 인자와 환경변수에는 없어야 한다. */
export const NEEDLE = "OPX-GOLDEN-NEEDLE-5d41";
/** 셸이나 명령줄을 거치면 깨지기 쉬운 글자를 모은 요청 글. 한 글자도 바뀌지 않고 표준 입력으로 도착해야 한다. */
export const TRICKY_REQUEST = [
  `한글 요청입니다: "큰따옴표" '작은따옴표' \\역슬래시\\ C:\\new\\table 100% %PATH% %% a & b && c | d ; e > f < g ^ h`,
  `둘째 줄 — 표식 ${NEEDLE} — $HOME \${X} \`역따옴표\` (괄호) #샵 ~물결 * ? 🙂`,
  "",
  "\t탭으로 시작하는 넷째 줄, 그리고 끝에 빈칸이 없는 마지막 글자.",
].join("\n");

// 하는 일 네 가지: 오너 작업 · 예약 · 요약 · 검토 흐름(오너 → 리뷰어 → 오너 → 리뷰어 → 중재자 → 오너 → 최종 수정 확인)
const JOBS = ["work", "schedule", "compact", "review"];
const SANDBOX = "샌드박스 켬";
const SANDBOX_REFUSED = `${SANDBOX}/시작 거부 (윈도우)`;
const GIT_COLUMN = "git 작업 폴더";
const GIT_CASE = `${GIT_COLUMN}/review`;
const COMMAND_CASES = ["명령어/슬래시 명령 목록", "명령어/슬래시 명령 목록 (코드 잠금 · 다른 기기 켬)", "명령어/슬래시 명령을 느낌표 명령으로", "명령어/한국어 명령 별칭"];

/**
 * 설정 조합(열). env: 봇에 주는 설정, style: 메시지를 어떻게 건네는지, resume: 같은 채널에서 먼저 한 번 대화해 둔다
 *   style.status = 진행 상황을 올릴 수단이 있다 (실제 디스코드에서는 늘 있다. 이때 봇은 스트림 방식으로 Claude를 띄운다)
 *   style.ask    = 버튼으로 허용·거부를 물을 수단이 있다
 *   style.sendAs = 역할 이름으로 올릴 수단이 있다
 */
export const ARGV_COLUMNS = [
  { name: "기본", env: {}, style: {}, cases: JOBS },
  { name: "진행 표시 있음", env: {}, style: { status: true, sendAs: true }, cases: JOBS },
  { name: "채팅 승인 켬", env: { APPROVALS: "on" }, style: { status: true, sendAs: true, ask: true }, cases: JOBS },
  { name: "이어가는 대화", env: {}, style: {}, resume: true, cases: JOBS },
  { name: "도구 최소화 끔", env: { MINIMAL_TOOLS: "false" }, style: {}, cases: JOBS },
  { name: "모델 지정", env: { MODEL: "opus" }, style: {}, cases: JOBS },
  { name: "추가 옵션", env: { CLAUDE_EXTRA_ARGS: `--golden-extra-flag --golden-extra-option "two words" 'single quoted'` }, style: {}, cases: JOBS },
  { name: SANDBOX, env: { SANDBOX: "true" }, style: {}, cases: JOBS },
  // late: 나중에 더한 열. 기준 파일에서도 있던 경우들 뒤에 적는다
  { name: "셸 명령 허용", env: { ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep,Bash(npm test),Bash(git status *)" }, style: {}, cases: JOBS, late: true },
];

// 검토 흐름의 다른 갈래와, 앞선 일의 내용이 다음 요청에 이어지는 경우
const REBUTTAL = "검토 갈래/반박과 다시 고치기";
const ANSWER_ONLY = "검토 갈래/결과물이 답변뿐";
const AFTER_RULING = { "이어지는 요청/중재 ACCEPT 뒤": "ACCEPT", "이어지는 요청/중재 ESCALATE 뒤": "ESCALATE" };
const AFTER_COMPACT = "이어지는 요청/!요약 뒤";
const SCHEDULED_REVIEW = "예약 검토/새 대화";
const GIT_FLOWS = [REBUTTAL, ANSWER_ONLY]; // 파일이 바뀌었는지는 git 작업 폴더에서만 알 수 있다
export const FLOW_CASES = [...GIT_FLOWS, ...Object.keys(AFTER_RULING), AFTER_COMPACT, SCHEDULED_REVIEW];

/** 인자 기준 파일에 있어야 하는 경우의 이름 (글 표는 빼고). 샌드박스 열은 윈도우에서 봇이 켜지지 않으므로 경우가 다르다. */
export function argvCaseNames(platform = process.platform) {
  const names = [];
  for (const col of ARGV_COLUMNS) {
    if (col.name === SANDBOX && platform === "win32") names.push(SANDBOX_REFUSED);
    else for (const job of col.cases) names.push(`${col.name}/${job}`);
  }
  return [...names, GIT_CASE, ...COMMAND_CASES, ...FLOW_CASES];
}

const ENV_CASE = "환경변수 이름/오너 실행";
export const ROLE_ENV_CASES = ["환경변수 이름/검토 흐름의 모든 역할", "환경변수 이름/예약과 요약"];
export const STDIN_CLOSE_CASES = ["표준 입력 닫힘/진행 표시 방식", "표준 입력 닫힘/채팅 승인 방식"];
const STDIN_CASES = ["표준 입력/결과만 받는 방식", "표준 입력/진행 표시 방식"];
const SCREEN_CASES = [
  "화면/!도움말", "화면/!상태", "화면/!보안", "화면/!예약 목록 (없음)", "화면/!예약 (추가)", "화면/!예약 목록 (둘)",
  "화면/진행 카드 (오너)", "화면/진행 카드 (리뷰어)", "화면/진행 카드 (중재자)", "화면/승인 요청", "화면/검토 결과",
];
// !보안의 .env 권한 줄은 운영체제마다 일부러 다르다
const envFileCase = (platform) => (platform === "win32" ? "화면/!보안 (.env 있음 · 윈도우)" : "화면/!보안 (.env 있음 · 리눅스·macOS)");
const TIMEOUT_CASES = ["실패 문구/시간 초과", "실패 문구/하루 한도"];
const FAILURE_CASES = ["실패 문구/중단", "실패 문구/최대 턴", "실패 문구/결과 없음", "실패 문구/실행 실패", "실패 문구/오류로 끝난 결과"];

/** 동작 기준 파일에 있어야 하는 경우의 이름 */
export function behaviorCaseNames(platform = process.platform) {
  return [ENV_CASE, ...STDIN_CASES, ...SCREEN_CASES, envFileCase(platform), ...TIMEOUT_CASES, ...FAILURE_CASES, ...ROLE_ENV_CASES, ...STDIN_CLOSE_CASES];
}

// ── 기준 파일 읽기 · 비교 ─────────────────────────────

/** 기준 파일(test/fixtures/<name>)을 읽는다. 꼴: { about: [설명], cases: { 경우 이름: 값 } } */
export function readGolden(name) {
  const data = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
  if (!data || typeof data !== "object" || !data.cases || typeof data.cases !== "object" || Array.isArray(data.cases)) throw new Error(`${name}: { "cases": { … } } 꼴이 아니다`);
  return data;
}

const isRef = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && typeof v.글 === "string";

/** 기준 파일의 글 표에서 '내용 → 이름'을 만든다 (찍을 때 긴 인자를 이름으로 바꾸는 데 쓴다) */
export function textsOf(golden) {
  const texts = new Map();
  for (const [name, lines] of Object.entries(golden.cases)) {
    if (name.startsWith(TEXT_PREFIX) && Array.isArray(lines)) texts.set(lines.join("\n"), name.slice(TEXT_PREFIX.length));
  }
  return texts;
}

/** 값 안에서 글 표를 가리키는 곳({ "글": 이름 })을 모두 찾아, 가리키는 경우 이름('글/이름')들을 돌려준다 */
export function textRefs(value) {
  if (isRef(value)) return [TEXT_PREFIX + value.글];
  if (Array.isArray(value)) return value.flatMap(textRefs);
  if (value && typeof value === "object") return Object.values(value).flatMap(textRefs);
  return [];
}

/** 찍은 경우들(actual)이 기준 파일과 같은지 본다. 다르면 어느 경우인지와 지금 값을 알려 준다 (순서까지 그대로 비교). */
export function sameAsGolden(actual, golden) {
  for (const [name, value] of Object.entries(actual)) {
    const show = `── 지금 값 (${name}) ──\n${pretty(value, 0)}`;
    assert.ok(Object.hasOwn(golden.cases, name), `기준 파일에 없는 경우: ${name}\n${show}`);
    try {
      assert.deepStrictEqual(value, golden.cases[name]);
    } catch (e) {
      throw new assert.AssertionError({
        message: `기준 파일과 다르다: ${name}\n${e.message}\n${show}`,
        actual: value,
        expected: golden.cases[name],
        operator: "deepStrictEqual",
      });
    }
  }
}

// ── 기준 파일 쓰기 (사람이 읽고 비교하기 쉬운 꼴) ──────

const isPrimitive = (v) => v === null || typeof v !== "object";
// 길어도 한 줄로 적는 값: 글자·숫자, 그런 것만 든 목록(인자 목록은 호출마다 한 줄). 그 밖의 값은 100자를 넘으면 여러 줄로 편다.
const isFlat = (v) => isPrimitive(v) || (Array.isArray(v) && v.every((x) => isPrimitive(x) || isRef(x)));
function inline(v) {
  if (isPrimitive(v)) return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(inline).join(", ")}]`;
  const parts = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${inline(x)}`);
  return parts.length ? `{ ${parts.join(", ")} }` : "{}";
}
function pretty(v, indent, spread = false) {
  const one = inline(v);
  if (!spread && (isFlat(v) || one.length <= 100)) return one;
  const pad = " ".repeat(indent + 2);
  const end = " ".repeat(indent);
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => pad + pretty(x, indent + 2)).join(",\n")}\n${end}]` : "[]";
  const entries = Object.entries(v);
  return entries.length ? `{\n${entries.map(([k, x]) => `${pad}${JSON.stringify(k)}: ${pretty(x, indent + 2)}`).join(",\n")}\n${end}}` : "{}";
}

/** 기준 파일의 글. 줄바꿈은 LF만 쓴다. 설명과 글 표는 한 줄에 하나씩, 인자 목록은 호출마다 한 줄로 적는다. */
export function formatGolden({ about, cases }) {
  const names = Object.keys(cases);
  const body = names.map((name, i) => `    ${JSON.stringify(name)}: ${pretty(cases[name], 4, name.startsWith(TEXT_PREFIX))}${i < names.length - 1 ? "," : ""}`);
  return ["{", `  "about": ${pretty(about, 2, true)},`, '  "cases": {', ...body, "  }", "}"].join("\n") + "\n";
}

// ── 봇을 돌릴 임시 환경 ───────────────────────────────

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** PATH에서 찾은 git의 전체 경로 (없으면 null) */
export const findGit = () => findOnPath("git", process.env.PATH, { isFile });

// 한 번 쓰고 지우는 폴더를 만들어 fn에 넘긴다: ws(작업 폴더) · state(상태) · config(봇을 켜는 폴더) · home · temp · fake(가짜 Claude 대본과 기록) · bin(PATH)
async function withRoot(fn) {
  if (fs.existsSync(path.join(ROOT, ".env"))) {
    throw new Error("봇 폴더에 .env가 있어서 돌리지 않는다: 그 파일의 설정이 결과에 섞여 든다 (.env가 없는 사본에서 돌린다)");
  }
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "opx-golden-")));
  const dirs = { root, path: [] };
  try {
    for (const name of ["ws", "state", "config", "home", "temp", "fake", "bin"]) {
      dirs[name] = path.join(root, name);
      fs.mkdirSync(dirs[name]);
    }
    // config 폴더에 .env를 쓰지 않는다: ENV_FILE(CONFIG_DIR/.env)이 존재하게 되면 !보안 카드의 .env 줄이
    // 운영체제마다 다른 '있음' 분기로 들어가 "화면/!보안" 경우의 단일 기준이 깨진다.
    // 위의 가드(봇 폴더에 .env가 있으면 돌리지 않음)가 자식 프로세스가 사용자 실제 .env를 물려받는 것을 이미 막는다.
    dirs.path.push(dirs.bin);
    if (!WIN) {
      // 가짜 Claude 스크립트의 첫 줄(#!/usr/bin/env node)이 node를 찾을 수 있게, PATH에 넣는 폴더에 node만 둔다
      try {
        fs.symlinkSync(process.execPath, path.join(dirs.bin, "node"));
      } catch {
        dirs.path.push(path.dirname(process.execPath));
      }
    }
    return await fn(dirs);
  } finally {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      /* 지우지 못한 임시 폴더는 남겨 둔다 (결과에는 영향이 없다) */
    }
  }
}

// 봇을 돌리는 프로세스에 줄 환경변수. 물려주지 않고 처음부터 짓는다. 이름은 운영체제가 달라도 같다.
function envFor(dirs, { fake = "", gitExe = "", settings = {} } = {}) {
  return {
    SystemRoot: process.env.SystemRoot || "C:\\Windows",
    PATH: [...dirs.path, ...(gitExe ? [path.dirname(gitExe)] : [])].join(path.delimiter),
    HOME: dirs.home,
    USERPROFILE: dirs.home,
    TEMP: dirs.temp,
    TMP: dirs.temp,
    TMPDIR: dirs.temp,
    GIT_CEILING_DIRECTORIES: dirs.root,
    DISCORD_BOT_TOKEN: TEST_TOKEN,
    ALLOWED_USER_IDS: "1",
    CLAUDE_BIN: fake || process.execPath, // 가짜 Claude를 쓰지 않는 일감에서는 실행되지 않는다 (봇이 켜질 때 파일이 있는지만 본다)
    WORKING_DIR: dirs.ws,
    STATE_DIR: dirs.state,
    FAKE_SCRIPT: path.join(dirs.fake, "script.json"),
    FAKE_STATE: dirs.fake,
    ...settings,
  };
}

// 이 파일을 --child로 띄워 일감을 돌린다. 돌려주는 것: { code, signal, stderr, result(결과 파일의 내용, 없으면 null) }
function runChild(dirs, env, job, timeoutMs = 150_000) {
  return new Promise((resolve, reject) => {
    const jobFile = path.join(dirs.root, "job.json");
    const resultFile = path.join(dirs.root, "result.json");
    fs.writeFileSync(jobFile, JSON.stringify({ ...job, resultFile, fakeDir: dirs.fake }));
    const child = spawn(process.execPath, [SELF, "--child", jobFile], { cwd: dirs.config, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr += d));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      let result = null;
      try {
        result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
      } catch {
        /* 결과를 남기지 못하고 끝났다 */
      }
      resolve({ code, signal, stdout, stderr, result });
    });
  });
}

function needResult(r, what) {
  if (r.result) return r.result;
  const tail = (r.stderr || r.stdout).trim().split("\n").slice(-15).join("\n");
  throw new Error(`${what}: 봇을 돌린 프로세스가 결과를 남기지 못했다 (끝난 값 ${r.code}${r.signal ? `, 신호 ${r.signal}` : ""})\n${tail}`);
}

function needFake(fake) {
  if (!fake) throw new Error("가짜 Claude 실행 파일이 필요하다 (tools/fake-bin.mjs의 fakeClaudeBin)");
}

function expectNames(got, names, what) {
  assert.deepEqual(Object.keys(got).sort(), [...names].sort(), `${what}: 돌려받은 경우가 정해진 것과 다르다`);
  return got;
}

// 환경마다 다른 경로를 자리 표시로 바꾼다 (긴 경로부터. 윈도우 경로는 역슬래시를 겹쳐 쓴 꼴과 슬래시로 쓴 꼴도 함께)
function marksFor(dirs) {
  const named = [
    [dirs.ws, "<WORK>"], [dirs.state, "<STATE>"], [dirs.config, "<CONFIG>"], [dirs.home, "<HOME>"], [dirs.temp, "<TEMP>"],
    [dirs.fake, "<FAKE>"], [dirs.bin, "<BIN>"], [dirs.root, "<ROOT>"], [ROOT, "<BOT>"],
  ];
  const marks = [];
  for (const [dir, mark] of named) {
    for (const form of new Set([dir, dir.replaceAll("\\", "\\\\"), dir.replaceAll("\\", "/")])) marks.push([form, mark]);
  }
  return marks.sort((a, b) => b[0].length - a[0].length);
}
function replacePaths(value, marks) {
  if (typeof value === "string") return marks.reduce((text, [from, to]) => text.split(from).join(to), value);
  if (Array.isArray(value)) return value.map((v) => replacePaths(v, marks));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replacePaths(v, marks)]));
  return value;
}

// 호출 기록을 기준 파일에 적는 꼴로 다듬는다: 경로 → 자리 표시, 대화 번호 → <SESSION>, 글 표에 있는 긴 인자 → { "글": 이름 }
function tidyCalls(cases, dirs, texts) {
  const marks = marksFor(dirs);
  const out = {};
  for (const [name, value] of Object.entries(cases)) {
    out[name] = {
      calls: value.calls.map((call) => ({
        role: call.role,
        argv: call.argv.map((arg, i) => {
          if (call.argv[i - 1] === "--resume" && arg === FAKE_SESSION) return "<SESSION>";
          const text = replacePaths(arg, marks);
          return text.length > LONG_TEXT && texts.has(text) ? { 글: texts.get(text) } : text;
        }),
        stdin: call.stdin,
      })),
    };
  }
  return out;
}

// ── 찍기: 실행 인자와 명령어 ──────────────────────────

/**
 * 설정 조합 하나(열)에서 네 가지 일을 돌려, 가짜 Claude가 받은 인자와 표준 입력의 지문을 돌려준다.
 * 돌려주는 것: { "열/일": { calls: [{ role, argv, stdin: { bytes, sha256 } }] } }
 * 샌드박스 열은 윈도우에서 봇이 켜지지 않는다. 그때는 { "샌드박스 켬/시작 거부 (윈도우)": { 끝난 값, 알림 } }
 */
export async function recordArgvColumn(name, { fake = "", texts = new Map() } = {}) {
  const col = ARGV_COLUMNS.find((c) => c.name === name);
  if (!col) throw new Error(`모르는 설정 조합: ${name}`);
  const refused = col.name === SANDBOX && WIN;
  if (!refused) needFake(fake);
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs, { fake, settings: col.env }), {
      program: "argv-column",
      options: { column: col.name, jobs: col.cases, style: col.style, resume: Boolean(col.resume) },
    });
    if (refused) {
      // 봇이 켜지기 전에 까닭을 알리고 끝나야 한다 (결과를 남겼다면 켜진 것이다)
      if (r.result) throw new Error("윈도우에서 SANDBOX=true인데 봇이 켜졌다");
      const lines = r.stderr.trim().split("\n").map((l) => l.trim()).filter(Boolean);
      return { [SANDBOX_REFUSED]: { "끝난 값": r.code, 알림: lines[lines.length - 1] ?? "" } };
    }
    const got = tidyCalls(needResult(r, name), dirs, texts);
    return expectNames(got, col.cases.map((job) => `${col.name}/${job}`), name);
  });
}

/**
 * git 저장소인 작업 폴더에서 검토 흐름을 돌린다 (이 경우에만 PATH에 git이 있다).
 * 오너가 새 파일을 쓰므로, 리뷰어·중재자에게 가는 지시문에 변경 내역(git status)이 실린다.
 */
export async function recordGitReview({ fake = "", gitExe = "", texts = new Map(), job = GIT_REVIEW_JOB, name = GIT_CASE } = {}) {
  needFake(fake);
  if (!gitExe) throw new Error("git의 전체 경로가 필요하다 (findGit)");
  return withRoot(async (dirs) => {
    // 작업 폴더를 저장소로 만든다. 이 PC의 git 설정이 섞이지 않게 빈 설정 파일을 쓴다.
    const empty = path.join(dirs.root, "gitconfig-empty");
    fs.writeFileSync(empty, "");
    fs.writeFileSync(path.join(dirs.ws, "README.md"), "고정 시험용 작업 폴더\n");
    const env = { ...withoutGitLocation(process.env), GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: dirs.root, HOME: dirs.home, USERPROFILE: dirs.home };
    for (const args of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "base"]]) {
      const r = spawnSync(gitExe, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], {
        cwd: dirs.ws,
        encoding: "utf8",
        env,
        windowsHide: true,
        timeout: 60_000,
      });
      if (r.status !== 0) throw new Error(`git ${args[0]} 실패 (끝난 값 ${r.status})\n${r.stdout}${r.stderr}`);
    }
    const r = await runChild(dirs, envFor(dirs, { fake, gitExe }), job);
    return expectNames(tidyCalls(needResult(r, name), dirs, texts), [name], name);
  });
}
const GIT_REVIEW_JOB = { program: "argv-column", options: { column: GIT_COLUMN, jobs: ["review"], style: {}, resume: false, git: true } };

/** 검토 흐름의 갈래나 이어지는 요청 하나(FLOW_CASES)를 돌려, 받은 인자와 표준 입력의 지문을 돌려준다 */
export async function recordFlow(name, { fake = "", gitExe = "", texts = new Map() } = {}) {
  const job = { program: "flow", options: { name } };
  if (GIT_FLOWS.includes(name)) return recordGitReview({ fake, gitExe, texts, job, name });
  needFake(fake);
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs, { fake }), job);
    return expectNames(tidyCalls(needResult(r, name), dirs, texts), [name], name);
  });
}

/** 슬래시 명령 목록, 슬래시 명령이 바뀌는 느낌표 명령, 한국어 명령 별칭 (가짜 Claude 없이 돈다) */
export async function recordCommands() {
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs), { program: "commands" });
    return expectNames(replacePaths(needResult(r, "명령어"), marksFor(dirs)), COMMAND_CASES, "명령어");
  });
}

// ── 찍기: 환경변수 이름 · 표준 입력 · 화면 · 실패 문구 ─

// 프로세스를 띄울 때 운영체제가 스스로 더하는 이름 (시험이 준 것이 아니어도 '모르는 이름'으로 치지 않는다)
const OS_ADDED = {
  win32: ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"],
  darwin: ["__CF_USER_TEXT_ENCODING"],
};

/**
 * 시험이 지은 환경(봇 토큰 · 잠금 비밀값 · API 키 두 가지 · 봇 설정 · 구독 토큰 · 실행 파일 경로 · 홈 폴더 · 모르는 이름)에서
 * 어떤 이름이 Claude에게 넘어가고 어떤 이름이 빠지는지. 값은 적지 않는다.
 * 돌려주는 것: { given: 준 이름, kept: 넘어간 이름, dropped: 빠진 이름, extra: 준 적 없는데 넘어간 이름 }
 */
export async function recordEnvNames({ fake = "" } = {}) {
  needFake(fake);
  return withRoot(async (dirs) => {
    const env = envFor(dirs, {
      fake,
      settings: {
        TOTP_SECRET: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", // 시험용으로 적어 둔 값 (실제 잠금에 쓰는 값이 아니다)
        ANTHROPIC_API_KEY: "test-api-key",
        ANTHROPIC_AUTH_TOKEN: "test-auth-token",
        CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
        TIMEZONE: "Asia/Seoul",
        ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
        OPX_GOLDEN_UNKNOWN_NAME: "1",
      },
    });
    const seen = needResult(await runChild(dirs, env, { program: "env-names" }), ENV_CASE).env;
    const fold = WIN ? (n) => n.toUpperCase() : (n) => n; // 윈도우는 이름의 대소문자를 가리지 않는다
    const given = Object.keys(env).sort();
    const arrived = new Set(seen.map(fold));
    const known = new Set([...given, ...(OS_ADDED[process.platform] || [])].map(fold));
    return {
      [ENV_CASE]: {
        given,
        kept: given.filter((n) => arrived.has(fold(n))),
        dropped: given.filter((n) => !arrived.has(fold(n))),
        extra: seen.filter((n) => !known.has(fold(n))).sort(),
      },
    };
  });
}

/**
 * 여섯 역할의 모든 호출에서 어떤 환경변수 이름이 빠지고, 준 적 없는 이름이 넘어가는지. 값은 적지 않는다.
 * 돌려주는 것: { 경우: { given: 준 이름, calls: [{ role, dropped: 빠진 이름, extra: 준 적 없는데 넘어간 이름 }] } }
 */
export async function recordRoleEnvNames({ fake = "" } = {}) {
  needFake(fake);
  return withRoot(async (dirs) => {
    const env = envFor(dirs, {
      fake,
      settings: {
        TOTP_SECRET: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", // 시험용으로 적어 둔 값 (실제 잠금에 쓰는 값이 아니다)
        ANTHROPIC_API_KEY: "test-api-key",
        ANTHROPIC_AUTH_TOKEN: "test-auth-token",
        CLAUDE_CODE_OAUTH_TOKEN: "test-oauth-token",
        OPX_GOLDEN_UNKNOWN_NAME: "1",
      },
    });
    const got = needResult(await runChild(dirs, env, { program: "role-env-names" }), "환경변수 이름");
    const fold = WIN ? (n) => n.toUpperCase() : (n) => n;
    const given = Object.keys(env).sort();
    const known = new Set([...given, ...(OS_ADDED[process.platform] || [])].map(fold));
    const look = ({ role, env: seen }) => {
      const arrived = new Set(seen.map(fold));
      return { role, dropped: given.filter((n) => !arrived.has(fold(n))), extra: seen.filter((n) => !known.has(fold(n))).sort() };
    };
    return expectNames(Object.fromEntries(Object.entries(got).map(([name, calls]) => [name, { given, calls: calls.map(look) }])), ROLE_ENV_CASES, "환경변수 이름");
  });
}

/** 진행 표시 방식에서 첫 줄 뒤에 더 받은 것이 있는지, 결과를 내보낸 뒤 표준 입력이 정해진 시간 안에 닫히는지 */
export async function recordStdinClose({ fake = "" } = {}) {
  needFake(fake);
  const got = {};
  for (const name of STDIN_CLOSE_CASES) {
    const ask = name === STDIN_CLOSE_CASES[1]; // 채팅 승인을 켠 봇과 끈 봇을 따로 띄운다
    await withRoot(async (dirs) => {
      const r = await runChild(dirs, envFor(dirs, { fake, settings: { APPROVALS: ask ? "on" : "off" } }), { program: "stdin-close", options: { name, ask } });
      Object.assign(got, expectNames(needResult(r, name), [name], name));
    });
  }
  return got;
}

/** 깨지기 쉬운 글자가 든 요청 글을 두 방식(결과만 받기 · 진행 표시)으로 보내, 표준 입력의 지문과 표식이 있던 곳을 돌려준다 */
export async function recordStdin({ fake = "" } = {}) {
  needFake(fake);
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs, { fake, settings: { FAKE_NEEDLE: NEEDLE } }), { program: "stdin" });
    return expectNames(needResult(r, "표준 입력"), STDIN_CASES, "표준 입력");
  });
}

/** !도움말 · !상태 · !보안 · 예약 목록, 진행 카드, 승인 요청 문구, 검토 결과 카드 (가짜 Claude 없이 돈다) */
export async function recordScreens() {
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs), { program: "screens" });
    return expectNames(replacePaths(needResult(r, "화면"), marksFor(dirs)), SCREEN_CASES, "화면");
  });
}

/** 설정 파일(.env)이 있을 때의 !보안 카드. 권한 줄이 운영체제마다 일부러 다르다. */
export async function recordEnvFileCard() {
  return withRoot(async (dirs) => {
    fs.writeFileSync(path.join(dirs.config, ".env"), "# 고정 시험용 설정 파일 (설정도 비밀값도 없다)\n", { mode: 0o600 });
    const r = await runChild(dirs, envFor(dirs), { program: "env-file-card" });
    return expectNames(replacePaths(needResult(r, "화면"), marksFor(dirs)), [envFileCase(process.platform)], "화면");
  });
}

/** 실패 문구: 시간 초과(1초로 줄인 제한) · 하루 한도(1회) */
export async function recordTimeoutAndLimit({ fake = "" } = {}) {
  needFake(fake);
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs, { fake, settings: { TIMEOUT_SEC: "1", DAILY_RUN_LIMIT: "1" } }), { program: "timeout-limit" });
    return expectNames(replacePaths(needResult(r, "실패 문구"), marksFor(dirs)), TIMEOUT_CASES, "실패 문구");
  });
}

/** 실패 문구: 중단 · 최대 턴 · 결과 없음 · 실행 실패(코드와 원문) · 오류로 끝난 결과 */
export async function recordFailures({ fake = "" } = {}) {
  needFake(fake);
  return withRoot(async (dirs) => {
    const r = await runChild(dirs, envFor(dirs, { fake }), { program: "failures" });
    return expectNames(replacePaths(needResult(r, "실패 문구"), marksFor(dirs)), FAILURE_CASES, "실패 문구");
  });
}

// ══ 여기부터는 봇을 돌리는 프로세스(--child)에서만 쓴다 ══════════════

const TASKS = {
  setup: "작업 폴더에 어떤 파일이 있는지 알려 줘",
  work: "README 파일에 사용법을 한 줄 더해 줘",
  schedule: "테스트를 돌리고 실패한 것만 알려 줘",
  keep: "결정 사항과 고친 파일만 남겨",
  review: "설명 문서의 오타를 고쳐 줘",
  next: "그럼 그렇게 마무리해 줘",
};
const STDIN_CLOSE_MS = 5000; // 결과가 나온 뒤 표준 입력이 닫히기를 기다리는 시간 (봇이 스스로 정리하는 10초보다 짧게)

// 검토 흐름을 최종 수정 확인까지 끌고 가는 대본: 지적 → 고침 → 진전 없음 → 중재(FIX) → 최종 수정 → 확인(DONE)
// git 작업 폴더에서는 오너가 차례마다 새 파일을 다른 크기로 써서 '파일을 고쳤다'로 읽히게 한다.
function reviewScript(git) {
  const write = (n) => (git ? { write: { "notes.txt": "고친 내용\n".repeat(n) } } : {});
  return {
    owner: [
      { text: "처음 작업을 마쳤습니다.", ...write(1) },
      { text: "지적을 반영해 고쳤습니다.", ...write(2) },
      { text: "판정대로 마지막 수정을 했습니다.", ...write(3) },
    ],
    review: [{ text: "빠진 것이 하나 있습니다.\nVERDICT: CHANGES_REQUESTED" }, { text: "앞선 지적이 그대로입니다.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED" }],
    arbiter: [{ text: "고칠 것: 빠진 것 하나를 채운다.\nRULING: FIX" }],
    verify: [{ text: "모든 항목이 반영됐습니다.\nCHECK: DONE" }],
  };
}

// 봇이 올리려던 것 하나를 적는 꼴: 카드는 디스코드에 보내는 꼴(임베드 · 버튼)과 카드를 쓸 수 없을 때의 글, 글은 그대로
const view = (out) => (out && typeof out.toEmbed === "function" ? { 카드: out.toEmbed(), 버튼: out.toComponents(), 글: String(out) } : String(out ?? ""));

async function waitFor(check, ms, what) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(what);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function helpersFor(bot, job) {
  let count = 0;
  // 가짜 Claude의 대본과 기록 폴더를 새로 정한다. 그 뒤의 호출부터 적용된다 (봇은 실행할 때마다 환경변수를 다시 읽는다).
  const useFake = (script) => {
    const dir = path.join(job.fakeDir, String(++count));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script));
    process.env.FAKE_SCRIPT = path.join(dir, "script.json");
    process.env.FAKE_STATE = dir;
    return dir;
  };
  const calls = (dir) => {
    const file = path.join(dir, "calls.jsonl");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  };
  const handle = async () => ({ edit: async () => {}, remove: async () => {} });
  // 메시지 한 건을 봇에 건넨다. 돌려주는 것: 봇이 올린 것들
  const say = async (text, channel, style = {}) => {
    const posts = [];
    const msg = {
      text,
      channelId: channel,
      authorId: "1",
      attachments: [],
      reply: async (out) => void posts.push(view(out)),
      send: async (out) => void posts.push(view(out)),
      typing: () => () => {},
    };
    if (style.status) msg.status = handle;
    if (style.sendAs) msg.sendAs = async () => false;
    if (style.ask) msg.ask = async () => ({ allow: false, by: "golden" });
    await bot.handleMessage(msg);
    return posts;
  };
  // 예약 작업 한 건을 돌린다
  const schedule = async (prompt, channel, style = {}) => {
    const posts = [];
    const opts = {};
    if (style.status) opts.status = handle;
    if (style.sendAs) opts.sendAs = async () => false;
    const s = { id: 7, channel_id: channel, days: [0, 1, 2, 3, 4, 5, 6], time: "09:00", prompt, created_by: "1" };
    await bot.runScheduled(s, async (out) => void posts.push(view(out)), () => () => {}, opts);
    return posts;
  };
  return { bot, useFake, calls, say, schedule };
}

const PROGRAMS = {
  // 한 열의 일들을 차례로 돌린다. 일마다 채널과 가짜 Claude 기록 폴더를 따로 쓴다.
  async "argv-column"({ useFake, calls, say, schedule }, { column, jobs, style = {}, resume = false, git = false }) {
    const out = {};
    let channel = 100;
    for (const job of jobs) {
      const cid = String(++channel);
      if (resume || job === "compact") {
        // 먼저 한 번 대화해서 이어갈 대화를 만든다 (이 호출의 기록은 버린다)
        useFake({ owner: [{ text: "준비 작업을 마쳤습니다." }] });
        await say(TASKS.setup, cid, style);
      }
      const dir = useFake(job === "review" ? reviewScript(git) : { owner: [{ text: "작업을 마쳤습니다." }] });
      if (job === "work") await say(TASKS.work, cid, style);
      else if (job === "schedule") await schedule(TASKS.schedule, cid, style);
      else if (job === "compact") await say(`!요약 ${TASKS.keep}`, cid, style);
      else if (job === "review") await say(`!검토 ${TASKS.review}`, cid, style);
      else throw new Error(`모르는 일: ${job}`);
      const got = calls(dir);
      if (!got.length) throw new Error(`${column}/${job}: 가짜 Claude가 한 번도 불리지 않았다`);
      // 역할: 검토 흐름은 가짜 Claude가 지시문으로 알아낸 대로, 나머지는 무엇을 시켰는지에 따라
      const roleOf = (fakeRole) => {
        if (job === "review") return FAKE_ROLE[fakeRole] ?? `모르는 역할(${fakeRole})`;
        if (fakeRole !== "owner") return `오너가 아님(${fakeRole})`;
        return { work: "오너", schedule: "예약", compact: "요약" }[job];
      };
      out[`${column}/${job}`] = { calls: got.map((r) => ({ role: roleOf(r.role), argv: r.argv, stdin: r.stdin })) };
    }
    return out;
  },

  // 검토 흐름의 갈래와 이어지는 요청. '이어지는 요청'은 앞선 일을 마친 뒤의 요청 하나만 적는다.
  async flow({ useFake, calls, say, schedule }, { name }) {
    const cid = "700";
    const note = (n) => ({ write: { "notes.txt": "고친 내용\n".repeat(n) } });
    const asks = "빠진 것이 하나 있습니다.\nVERDICT: CHANGES_REQUESTED";
    let dir;
    if (name === REBUTTAL) {
      dir = useFake({
        owner: [
          { text: "처음 작업을 마쳤습니다.", ...note(1) },
          { text: "그 지적은 맞지 않습니다. 이미 들어 있습니다." }, // 파일을 바꾸지 않음 → 반박
          { text: "답변을 읽었지만 여전히 동의하지 않습니다." }, // 또 바꾸지 않음 → 중재
          { text: "판정대로 고쳤습니다.", ...note(2) },
          { text: "빠진 항목을 마저 고쳤습니다.", ...note(3) },
        ],
        review: [{ text: asks }, { text: "유지합니다. 파일에 없습니다.\nVERDICT: CHANGES_REQUESTED" }],
        arbiter: [{ text: "1. 빠진 것을 채운다.\n2. 제목을 고친다.\nRULING: FIX" }],
        verify: [{ text: "2번이 반영되지 않았습니다.\nCHECK: NOT_DONE" }, { text: "모두 반영됐습니다.\nCHECK: DONE" }],
      });
      await say(`!검토 ${TASKS.review}`, cid);
    } else if (name === ANSWER_ONLY) {
      dir = useFake({
        owner: [{ text: "파일은 두 개입니다." }, { text: "다시 세어 보니 파일은 하나입니다." }],
        review: [{ text: asks }, { text: "이제 맞습니다.\nPROGRESS: YES\nVERDICT: APPROVED" }],
      });
      await say(`!검토 ${TASKS.setup}`, cid);
    } else if (Object.hasOwn(AFTER_RULING, name)) {
      useFake({ ...reviewScript(false), arbiter: [{ text: `쟁점을 살펴봤습니다.\nRULING: ${AFTER_RULING[name]}` }] });
      await say(`!검토 ${TASKS.review}`, cid);
      dir = useFake({ owner: [{ text: "마무리했습니다." }] });
      await say(TASKS.next, cid);
    } else if (name === AFTER_COMPACT) {
      useFake({ owner: [{ text: "준비 작업을 마쳤습니다." }, { text: "지금까지의 결정: 제목은 그대로 둔다." }] });
      await say(TASKS.setup, cid);
      await say(`!요약 ${TASKS.keep}`, cid);
      dir = useFake({ owner: [{ text: "마무리했습니다." }] });
      await say(TASKS.next, cid);
    } else if (name === SCHEDULED_REVIEW) {
      dir = useFake(reviewScript(false));
      await schedule(`!검토 ${TASKS.review}`, cid);
    } else throw new Error(`모르는 갈래: ${name}`);
    return { [name]: { calls: calls(dir).map((r) => ({ role: FAKE_ROLE[r.role] ?? `모르는 역할(${r.role})`, argv: r.argv, stdin: r.stdin })) } };
  },

  async "role-env-names"({ useFake, calls, say, schedule }, _options, security) {
    await say(`!잠금해제 ${security.totpAt(process.env.TOTP_SECRET, security.totpCounter())}`, "300"); // 봇이 잠겨 있으므로 먼저 푼다
    const one = async (script, run, role) => {
      const dir = useFake(script);
      await run();
      return calls(dir).map((r) => ({ role: role ?? FAKE_ROLE[r.role] ?? `모르는 역할(${r.role})`, env: r.env }));
    };
    const done = { owner: [{ text: "작업을 마쳤습니다." }] };
    return {
      [ROLE_ENV_CASES[0]]: await one(reviewScript(false), () => say(`!검토 ${TASKS.review}`, "300")),
      [ROLE_ENV_CASES[1]]: [
        ...(await one(done, () => schedule(TASKS.schedule, "300"), "예약")),
        ...(await one(done, () => say("!요약", "300"), "요약")),
      ],
    };
  },

  async "stdin-close"({ useFake, say }, { name, ask }) {
    const dir = useFake({ owner: [{ text: "받았습니다.", watchStdin: STDIN_CLOSE_MS }] });
    const seen = path.join(dir, "stdin-watch.json");
    await say(TASKS.work, "800", { status: true, ask });
    await waitFor(() => fs.existsSync(seen), STDIN_CLOSE_MS + 5000, "가짜 Claude가 표준 입력을 지켜본 기록을 남기지 않았다");
    return { [name]: JSON.parse(fs.readFileSync(seen, "utf8")) };
  },

  async commands({ bot }) {
    const slash = [
      ["도움말", {}], ["작업", { 내용: " 할 일 " }], ["검토", { 내용: "할 일" }], ["상태", {}], ["중단", {}], ["사용량", {}], ["맥락", {}],
      ["요약", {}], ["요약", { 남길내용: "결정만" }], ["초기화", {}], ["초기화", { 범위: "all" }],
      ["예약", { 언제: "평일 09:00", 작업: "할 일" }, "추가"], ["예약", {}, "목록"], ["예약", { 번호: 3 }, "삭제"],
      ["시스템", {}], ["보안", {}], ["잠금해제", { 코드: " 123456 " }], ["잠금", {}], ["기기", {}], ["없는명령", {}],
    ];
    const korean = [
      "!도움말", "!검토 할 일", "!예약 평일 09:00 할 일", "!예약 목록", "!예약 삭제 3", "!맥락", "!컨텍스트", "!요약 남길 내용", "!사용량", "!상태",
      "!시스템", "!보안", "!중단", "!취소", "!초기화", "!초기화 전체", "!초기화 모두", "!기기", "!기기 추가 서버 user@host", "!기기 삭제 서버",
      "!잠금", "!잠금해제 123456", "!해제 123456", "!help", "!없는명령 그대로", "느낌표 없는 글",
    ];
    return {
      [COMMAND_CASES[0]]: bot.slashCommands({ totp: false, remote: false }),
      [COMMAND_CASES[1]]: bot.slashCommands({ totp: true, remote: true }),
      [COMMAND_CASES[2]]: slash.map(([name, input, sub = null]) => ({ 명령: name, 하위: sub, 입력: input, 글: bot.slashToText(name, (key) => input[key], sub) })),
      [COMMAND_CASES[3]]: Object.fromEntries(korean.map((text) => [text, bot.normalizeCommand(text)])),
    };
  },

  async "env-names"({ useFake, calls, say }, _options, security) {
    // 잠금 비밀값을 주었으므로 봇이 잠겨 있다. 지금 시각의 코드로 먼저 푼다.
    const unlocked = await say(`!잠금해제 ${security.totpAt(process.env.TOTP_SECRET, security.totpCounter())}`, "300");
    const dir = useFake({ owner: [{ text: "작업을 마쳤습니다." }] });
    await say(TASKS.work, "300");
    const got = calls(dir);
    if (got.length !== 1) throw new Error(`가짜 Claude가 한 번 불려야 하는데 ${got.length}번 불렸다 (잠금 해제의 답: ${JSON.stringify(unlocked)})`);
    return { env: got[0].env };
  },

  async stdin({ useFake, calls, say }) {
    const one = async (channel, style) => {
      const dir = useFake({ owner: [{ text: "받았습니다." }] });
      await say(TRICKY_REQUEST, channel, style);
      const got = calls(dir);
      if (got.length !== 1) throw new Error(`가짜 Claude가 한 번 불려야 하는데 ${got.length}번 불렸다`);
      return { stdin: got[0].stdin, needle: got[0].needle };
    };
    return { [STDIN_CASES[0]]: await one("401", {}), [STDIN_CASES[1]]: await one("402", { status: true }) };
  },

  async screens({ bot, say }) {
    const one = async (text) => {
      const posts = await say(text, "200");
      if (posts.length !== 1) throw new Error(`${text}: 답이 하나여야 하는데 ${posts.length}개다`);
      return posts[0];
    };
    const out = {};
    out["화면/!도움말"] = await one("!도움말");
    out["화면/!상태"] = await one("!상태");
    out["화면/!보안"] = await one("!보안");
    out["화면/!예약 목록 (없음)"] = await one("!예약 목록");
    out["화면/!예약 (추가)"] = [await one("!예약 평일 09:00 테스트를 돌리고 실패한 것만 알려 줘"), await one("!예약 월,수,금 18:30 저장소 상태 확인")];
    out["화면/!예약 목록 (둘)"] = await one("!예약 목록");

    // 진행 카드: 카드를 만드는 함수를 직접 불러, 정해진 순서로 단계를 넣으며 카드가 어떻게 바뀌는지 적는다.
    // 걸린 시간은 실행할 때마다 다르므로 <경과>로 바꾼다.
    const tools = [
      ["Read", { file_path: path.join(bot.WORKING_DIR, "notes.txt") }], // 작업 폴더 안의 파일은 짧은 이름으로
      ["Grep", { pattern: "TODO|FIXME" }],
      ["Edit", { file_path: "app.js" }],
      ["Write", { file_path: "/etc/hosts" }], // 작업 폴더 밖의 경로는 그대로
      ["Bash", { command: "npm test -- --watch=false" }],
      ["WebSearch", { query: "node test runner" }],
      ["mcp__files__list_*", {}], // 모르는 도구는 이름 그대로 (꾸밈 글자는 카드에서 풀어 적는다)
      ["Glob", { pattern: "**/*.js" }],
      ["MultiEdit", { file_path: "lib.js" }],
      ["NotebookEdit", { notebook_path: "analysis.ipynb" }],
      ["WebFetch", { url: "https://example.com/docs" }],
    ];
    const lines = tools.map(([name, input]) => bot.describeTool(name, input));
    const hideElapsed = (v) => {
      if (v.카드?.footer?.text) v.카드.footer.text = v.카드.footer.text.replace(/^(\d+단계 · ).*$/, "$1<경과>");
      v.글 = v.글.replace(/^([^\n]* · \d+단계 · )[^\n]*/, "$1<경과>");
      return v;
    };
    // 단계를 하나 넣을 때마다 상태 카드가 한 번 올라오거나 고쳐진다. 그것을 기다렸다가 다음 단계를 넣는다.
    const cards = async (who, steps) => {
      const seen = [];
      let wake = null;
      const got = (card) => {
        seen.push(hideElapsed(view(card)));
        wake?.();
      };
      const ui = {
        status: async (card) => {
          got(card);
          return { edit: async (next) => got(next), remove: async () => {} };
        },
      };
      const progress = bot.makeProgress(ui, { interval: 0, reportEvery: 0, who });
      for (const step of steps) {
        const shown = new Promise((r) => (wake = r));
        progress.step(step);
        await shown;
      }
      await progress.done();
      return seen;
    };
    // 작업 진행 상황 알림(오래 걸릴 때 새 메시지로 올리는 글)을 count개 받을 때까지 기다린다
    const reports = async (who, { said = "", steps = [], count }) => {
      const seen = [];
      let wake = null;
      const enough = new Promise((r) => (wake = r));
      const ui = {
        status: async () => ({ edit: async () => {}, remove: async () => {} }),
        report: async (text) => {
          seen.push(String(text).replace(/ · [^·\n]+ 경과 · /, " · <경과> 경과 · "));
          if (seen.length >= count) wake();
        },
      };
      const progress = bot.makeProgress(ui, { interval: 0, reportEvery: 20, who });
      if (said) progress.say(said);
      for (const step of steps) progress.step(step);
      await enough;
      await progress.done();
      return seen.slice(0, count);
    };
    out["화면/진행 카드 (오너)"] = {
      "도구 한 줄": Object.fromEntries(tools.map(([name], i) => [name, lines[i]])),
      카드: await cards("owner", lines.slice(0, 7)), // 일곱 단계: 카드에는 마지막 다섯 단계만 남는다
      알림: await reports("owner", { said: "설명 문서부터 읽어 보겠습니다.", steps: lines.slice(0, 2), count: 2 }), // 첫 알림, 그리고 새 단계가 없을 때의 알림
    };
    out["화면/진행 카드 (리뷰어)"] = { 카드: await cards("reviewer", lines.slice(0, 2)), 알림: await reports("reviewer", { count: 1 }) };
    out["화면/진행 카드 (중재자)"] = { 카드: await cards("arbiter", lines.slice(0, 2)), 알림: await reports("arbiter", { steps: lines.slice(0, 1), count: 1 }) };

    // 승인 요청 문구: 글을 만드는 함수를 직접 부른다
    out["화면/승인 요청"] = {
      "셸 명령 (설명 있음 · 기본 대기 시간)": bot.approvalText("Bash", { command: "npm install --save-dev eslint", description: "린트 도구를 설치합니다" }),
      "셸 명령 (45초)": bot.approvalText("Bash", { command: "git push origin main" }, 45),
      "셸 명령 (90초)": bot.approvalText("Bash", { command: "npm test" }, 90),
      "파일 도구": bot.approvalText("Write", { file_path: "notes.txt", content: "첫 줄\n둘째 줄" }, 300),
      "코드 울타리가 든 명령": bot.approvalText("Bash", { command: "echo ```끝```" }, 300),
      "너무 긴 요청": bot.approvalText("Bash", { command: "x".repeat(1501) }, 300),
    };

    // 검토 결과 카드: 모든 결과 코드
    out["화면/검토 결과"] = {
      결과: Object.fromEntries(OUTCOME_CODES.map((code) => [code, view(bot.outcomeCard(code, { reviews: 2, fixes: 1, ms: 65_000 }))])),
      "횟수와 시간이 없을 때": view(bot.outcomeCard("approved")),
      "모르는 결과 코드": { 카드: bot.outcomeCard("없는-코드"), 글: bot.outcomeLine("없는-코드") },
    };
    return out;
  },

  async "env-file-card"({ say }) {
    const posts = await say("!보안", "200");
    if (posts.length !== 1) throw new Error(`!보안: 답이 하나여야 하는데 ${posts.length}개다`);
    return { [envFileCase(process.platform)]: posts[0] };
  },

  async "timeout-limit"({ useFake, say }) {
    useFake({ owner: [{ hang: true }] }); // 답하지 않는 Claude → 시간 제한(1초)에 걸린다
    const timedOut = await say(TASKS.work, "501");
    useFake({ owner: [{ text: "작업을 마쳤습니다." }] });
    await say(TASKS.work, "502"); // 오늘의 한 번을 쓴다
    const limited = await say(TASKS.work, "503");
    return { [TIMEOUT_CASES[0]]: { 답: timedOut }, [TIMEOUT_CASES[1]]: { 답: limited } };
  },

  async failures({ useFake, calls, say }) {
    const run = async (step, channel) => {
      useFake({ owner: [step] });
      return say(TASKS.work, channel);
    };
    const out = {};
    out["실패 문구/최대 턴"] = { 답: await run({ text: "절반까지 했습니다.", result: { subtype: "error_max_turns" } }, "601") };
    out["실패 문구/결과 없음"] = { 답: await run({ text: "" }, "602") };
    out["실패 문구/실행 실패"] = { 답: await run({ exit: 3, stderr: "가짜 오류: 로그인이 필요합니다" }, "603") };
    out["실패 문구/오류로 끝난 결과"] = { 답: await run({ text: "사용 한도에 도달했습니다.", result: { is_error: true } }, "604") };
    // 중단: 답하지 않는 Claude가 떠 있는 동안 !중단을 보낸다
    const dir = useFake({ owner: [{ hang: true }] });
    const working = say(TASKS.work, "605");
    await waitFor(() => calls(dir).length > 0, 60_000, "가짜 Claude가 시작되지 않았다");
    const stopped = await say("!중단", "605");
    out["실패 문구/중단"] = { "하던 작업의 답": await working, "중단 명령의 답": stopped, "하던 작업이 없을 때": await say("!중단", "606") };
    return out;
  },
};

async function childMain(jobFile) {
  if (process.env.DISCORD_BOT_TOKEN !== TEST_TOKEN || !process.env.WORKING_DIR || !process.env.STATE_DIR) {
    console.error("argv-case: --child는 이 도구가 지은 시험용 환경에서만 돈다.");
    process.exit(2);
  }
  if (!fs.existsSync(path.join(process.cwd(), ".env")) && fs.existsSync(path.join(ROOT, ".env"))) {
    console.error("argv-case: 봇 폴더에 .env가 있어서 돌리지 않는다 (그 파일의 설정이 결과에 섞여 든다).");
    process.exit(2);
  }
  const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
  const program = PROGRAMS[job.program];
  if (!program) throw new Error(`모르는 일감: ${job.program}`);
  const bot = await import(pathToFileURL(path.join(ROOT, "bot.js")).href);
  const security = await import(pathToFileURL(path.join(ROOT, "security.js")).href);
  const result = await program(helpersFor(bot, job), job.options || {}, security);
  fs.writeFileSync(job.resultFile, JSON.stringify(result));
  process.exit(0); // 봇이 걸어 둔 타이머를 기다리지 않고 끝낸다
}

// ══ 기준 파일 다시 찍기 (--record) ═════════════════════════════════

const ABOUT = {
  argv: [
    "봇이 Claude를 띄울 때 넘기는 실행 인자와 표준 입력의 지문, 그리고 명령어 목록을 찍어 둔 기준 파일. main의 2b9c570(PR #6~#10까지 합쳐진 봇) 동작에서 만들었다. 처음 기준은 6576fda였다.",
    "test/argv-golden.test.js가 지금의 동작을 이 파일과 한 글자씩, 순서까지 비교한다. 기능 스위치를 켜지 않았는데 달라지면 실패한다.",
    "경우 이름은 '설정 조합/하는 일'이다. 하는 일: work(오너 작업) · schedule(예약) · compact(요약) · review(검토 흐름: 오너 → 리뷰어 → 오너 → 리뷰어 → 중재자 → 오너 → 최종 수정 확인).",
    "설정 조합 '기본'은 진행 상황을 올릴 수단 없이 부른 것이고, 실제 디스코드에서 기본 설정으로 쓰는 길은 '진행 표시 있음'이다.",
    "자리 표시: <WORK> 작업 폴더 · <STATE> 상태 폴더 · <CONFIG> 봇을 켠 폴더 · <BOT> 봇 폴더 · <SESSION> 이어가는 대화 번호.",
    "긴 인자는 { \"글\": 이름 }으로 적고, 그 내용은 '글/이름' 경우에 줄 단위로 둔다. stdin은 표준 입력으로 넘긴 글의 바이트 수와 SHA-256 지문이다.",
    "있던 경우는 고치거나 지우지 않는다 (tools/check-fixtures.mjs가 확인한다). 승인된 변경은 test/fixtures/allowed-changes.json에 이유와 함께 적는다. 새 경우는 덧붙일 수 있다.",
    "다시 찍기: node tools/argv-case.mjs --record argv --write (다른 운영체제에서만 도는 경우는 있던 값을 그대로 둔다).",
  ],
  behavior: [
    "Claude에게 넘어가는 환경변수의 이름, 표준 입력, 화면(카드), 실패 문구를 찍어 둔 기준 파일. main의 2b9c570(PR #6~#10까지 합쳐진 봇) 동작에서 만들었다. 처음 기준은 6576fda였다.",
    "test/behavior-golden.test.js가 지금의 동작을 이 파일과 한 글자씩 비교한다. 기능 스위치를 켜지 않았는데 달라지면 실패한다.",
    "카드는 { 카드: 디스코드에 보내는 꼴, 버튼, 글: 카드를 쓸 수 없는 곳에 올리는 글 }로 적는다. 환경변수는 이름만 적고 값은 적지 않는다.",
    "자리 표시: <WORK> 작업 폴더 · <경과> 걸린 시간. '.env 있음' 경우는 운영체제마다 일부러 다른 줄이 있어 운영체제별로 따로 둔다.",
    "있던 경우는 고치거나 지우지 않는다 (tools/check-fixtures.mjs가 확인한다). 승인된 변경은 test/fixtures/allowed-changes.json에 이유와 함께 적는다. 새 경우는 덧붙일 수 있다.",
    "다시 찍기: node tools/argv-case.mjs --record behavior --write (다른 운영체제에서만 도는 경우는 있던 값을 그대로 둔다).",
  ],
};

// 기준 파일에 적는 순서 (운영체제마다 다른 경우는 나란히 둔다)
function orderOf(kind) {
  if (kind === "behavior") return [ENV_CASE, ...STDIN_CASES, ...SCREEN_CASES, envFileCase("win32"), envFileCase("linux"), ...TIMEOUT_CASES, ...FAILURE_CASES, ...ROLE_ENV_CASES, ...STDIN_CLOSE_CASES];
  const names = [];
  for (const col of ARGV_COLUMNS.filter((c) => !c.late)) {
    for (const job of col.cases) names.push(`${col.name}/${job}`);
    if (col.name === SANDBOX) names.push(SANDBOX_REFUSED);
  }
  return [...names, GIT_CASE, ...COMMAND_CASES, ...FLOW_CASES, ...ARGV_COLUMNS.filter((c) => c.late).flatMap((c) => c.cases.map((job) => `${c.name}/${job}`))];
}

// 정해진 순서로 경우를 모은다. 이번에 찍지 못한 경우(다른 운영체제에서만 도는 것)는 있던 값을 그대로 둔다.
function inOrder(order, now, old) {
  const cases = {};
  for (const name of order) {
    if (Object.hasOwn(now, name)) cases[name] = now[name];
    else if (old && Object.hasOwn(old.cases, name)) cases[name] = old.cases[name];
  }
  return cases;
}

const isLong = (arg) => typeof arg === "string" && arg.length > LONG_TEXT;

// 내용이 바뀐 글이 옛 이름을 이어 쓰게 한다: { 옛 이름 → 새 내용 }. 새 번호를 붙이면 있던 '글/이름' 경우가 사라진 것이 되기 때문이다.
// 옛 경우의 같은 자리(같은 역할의 같은 차례 호출에서, 같은 옵션 뒤)에 있던 글을 이어받는다. 옛 글이 아직 쓰이면 이어받지 않는다.
// 이번에 찍지 못한 경우(다른 운영체제에서만 도는 것)도 옛 글을 가리키면, 새 글이 하나로 분명할 때만 이어받는다.
function heirsOf(cases, old, fresh) {
  const inUse = new Set(); // 이번에 찍은 경우가 아직 쓰는 옛 이름
  const waiting = new Set(); // 이번에 찍지 못한 경우가 가리키는 옛 이름
  const next = new Map(); // 옛 이름 → 그 자리에 새로 온 글들
  for (const [name, value] of Object.entries(cases)) {
    if (!fresh.has(name)) {
      for (const ref of textRefs(value)) waiting.add(ref.slice(TEXT_PREFIX.length));
      continue;
    }
    const calls = value?.calls || [];
    calls.forEach((call, c) => {
      const turn = calls.slice(0, c).filter((x) => x.role === call.role).length;
      const before = (old[name]?.calls || []).filter((x) => x.role === call.role)[turn]?.argv || [];
      call.argv.forEach((arg, i) => {
        if (isRef(arg)) inUse.add(arg.글);
        if (!isLong(arg)) return;
        const was = before.find((a, k) => isRef(a) && before[k - 1] === call.argv[i - 1]);
        if (was) next.set(was.글, (next.get(was.글) || new Set()).add(arg));
      });
    });
  }
  // 새 글 하나는 이름 하나만 잇는다. 먼저 이은 이름이 다른 글로 옮길 수 있으면 자리를 내주게 해서, 되도록 많은 이름을 잇는다.
  const ownerOf = new Map(); // 새 내용 → 옛 이름
  const settle = (name, seen) => {
    for (const content of next.get(name)) {
      if (seen.has(content)) continue;
      seen.add(content);
      if (ownerOf.has(content) && !settle(ownerOf.get(content), seen)) continue;
      ownerOf.set(content, name);
      return true;
    }
    return false;
  };
  for (const [name, contents] of next) if (!inUse.has(name) && !(waiting.has(name) && contents.size > 1)) settle(name, new Set());
  return new Map([...ownerOf].map(([content, name]) => [name, content]));
}

// 아직 글 표에 없는 긴 인자에 이름을 붙여 { "글": 이름 }으로 바꾸고, 쓰이는 글만 모은 글 표를 돌려준다.
// old: 있던 기준 파일의 경우들, fresh: 이번에 찍은 경우의 이름들 (내용만 바뀐 글이 옛 이름을 이어 쓰게 하는 데 쓴다)
export function nameLongTexts(cases, texts, { old = {}, fresh = [] } = {}) {
  const contentOf = new Map([...texts].map(([content, name]) => [name, content]));
  for (const [name, content] of heirsOf(cases, old, new Set(fresh))) contentOf.set(name, content);
  const nameOf = new Map([...contentOf].map(([name, content]) => [content, name])); // 내용 → 이름
  const last = {};
  for (const name of contentOf.keys()) {
    const m = /^(.*) (\d+)$/.exec(name);
    if (m) last[m[1]] = Math.max(last[m[1]] || 0, Number(m[2]));
  }
  const used = new Set();
  for (const value of Object.values(cases)) {
    for (const call of value?.calls || []) {
      call.argv = call.argv.map((arg, i) => {
        if (isRef(arg)) {
          if (!contentOf.has(arg.글)) throw new Error(`글 표에 없는 글을 가리킨다: ${arg.글}`);
          used.add(arg.글);
          return arg;
        }
        if (!isLong(arg)) return arg;
        let name = nameOf.get(arg);
        if (!name) {
          const kind = TEXT_KINDS[call.argv[i - 1]] || "긴 인자";
          last[kind] = (last[kind] || 0) + 1;
          name = `${kind} ${last[kind]}`;
          nameOf.set(arg, name);
          contentOf.set(name, arg);
        }
        used.add(name);
        return { 글: name };
      });
    }
  }
  return Object.fromEntries([...used].sort().map((name) => [TEXT_PREFIX + name, contentOf.get(name).split("\n")]));
}

async function recordMain(kind, write) {
  const { fakeClaudeBin } = await import("./fake-bin.mjs");
  const fake = process.env.FAKE_SCRIPT_BIN || fakeClaudeBin();
  if (!fake) {
    console.error("가짜 Claude 실행 파일을 만들 수 없어서 찍을 수 없습니다 (윈도우는 Node 25.5 이상 필요).");
    return 1;
  }
  const name = `${kind}-golden.json`;
  let old = null;
  try {
    old = readGolden(name);
  } catch {
    /* 처음 찍는다 */
  }
  const now = {};
  let cases;
  if (kind === "argv") {
    const texts = old ? textsOf(old) : new Map();
    for (const col of ARGV_COLUMNS) Object.assign(now, await recordArgvColumn(col.name, { fake, texts }));
    const gitExe = findGit();
    if (gitExe) Object.assign(now, await recordGitReview({ fake, gitExe, texts }));
    Object.assign(now, await recordCommands());
    for (const flow of FLOW_CASES) if (gitExe || !GIT_FLOWS.includes(flow)) Object.assign(now, await recordFlow(flow, { fake, gitExe, texts }));
    cases = inOrder(orderOf(kind), now, old);
    Object.assign(cases, nameLongTexts(cases, texts, { old: old?.cases, fresh: Object.keys(now) }));
  } else {
    for (const record of [recordEnvNames, recordStdin, recordTimeoutAndLimit, recordFailures, recordRoleEnvNames, recordStdinClose]) Object.assign(now, await record({ fake }));
    Object.assign(now, await recordScreens(), await recordEnvFileCard());
    cases = inOrder(orderOf(kind), now, old);
  }
  const text = formatGolden({ about: ABOUT[kind], cases });
  assert.deepEqual(JSON.parse(text), { about: ABOUT[kind], cases }, "쓴 글을 다시 읽으면 같은 값이어야 한다");
  // 이 PC의 경로(사용자 이름이 든다)가 섞여 들지 않았는지 본다
  const low = text.toLowerCase();
  for (const dir of [os.homedir(), os.tmpdir()]) {
    for (const form of [dir, dir.replaceAll("\\", "\\\\"), dir.replaceAll("\\", "/")]) {
      if (low.includes(form.toLowerCase())) throw new Error("찍은 내용에 이 PC의 홈 폴더나 임시 폴더 경로가 들어 있어서 쓰지 않는다 (자리 표시로 바꾸지 못한 경로가 있다)");
    }
  }
  if (write) {
    fs.mkdirSync(FIXTURES, { recursive: true });
    fs.writeFileSync(path.join(FIXTURES, name), text);
    console.log(`test/fixtures/${name}: 경우 ${Object.keys(cases).length}개를 썼습니다 (이번에 찍은 것 ${Object.keys(now).length}개).`);
    // 찍지 못한 경우가 함께 쓰는 글이 바뀌었으면 알린다 (맞는지는 그 운영체제에서 시험을 돌려야 안다)
    const carried = Object.keys(cases).filter((n) => !Object.hasOwn(now, n) && textRefs(cases[n]).some((ref) => old && !isDeepStrictEqual(cases[ref], old.cases[ref])));
    if (carried.length) console.log(`  이 컴퓨터에서 찍지 못했지만 함께 쓰는 글이 바뀐 경우 ${carried.length}개 (그 운영체제에서 시험을 돌려 확인하세요): ${carried.join(", ")}`);
  } else {
    process.stdout.write(text);
  }
  return 0;
}

const USAGE = `쓰는 법: node tools/argv-case.mjs --record argv|behavior [--write]
  지금의 봇 동작을 기준 파일 꼴로 찍는다. --write를 주면 test/fixtures/<argv|behavior>-golden.json에 쓴다.
  (있던 경우를 고친 변경은 tools/check-fixtures.mjs가 막는다. 승인된 변경만 허용 목록에 이유와 함께 적는다.)`;

async function main(argv) {
  if (argv[0] === "--child" && argv.length === 2) return childMain(argv[1]);
  if (argv[0] === "--record" && ["argv", "behavior"].includes(argv[1]) && (argv.length === 2 || (argv.length === 3 && argv[2] === "--write"))) {
    return recordMain(argv[1], argv.length === 3);
  }
  console.error(USAGE);
  return 2;
}

// 직접 실행했을 때만 돈다 (시험은 이 파일을 불러서 쓴다)
const direct = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF);
  } catch {
    return false;
  }
})();
if (direct) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code ?? 0;
    },
    (e) => {
      console.error(e?.stack || e);
      process.exit(1);
    },
  );
}
