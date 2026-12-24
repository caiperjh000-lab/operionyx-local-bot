// 고정 파일 지킴이: node tools/check-fixtures.mjs --base <git 지점>
// 합쳐질 지점(--base)과 지금 폴더를 비교해서, 이미 있던 것이 고쳐지거나 사라졌으면 1로 끝난다.
//  - 고정 파일(test/fixtures/*-golden.json): 있던 경우의 값이 달라졌거나, 있던 경우가 사라졌다. 새 경우를 덧붙이는 것은 통과한다.
//  - 기존 시험 파일(그 지점의 test/baseline.json에 이름이 적힌 시험 파일 전부): 있던 줄이 고쳐지거나 사라졌다. 줄을 더하는 것은 통과한다.
// 승인된 변경이면 허용 목록(test/fixtures/allowed-changes.json)에 이유와 함께 적는다. 적힌 변경은 통과하고, 무엇을 왜 허용했는지 보여 준다.
//  - 사라진 경우는 허용 목록에 적어도 통과하지 않는다.
//  - 허용 목록에만 있고 실제로는 달라지지 않은 항목, 이유가 없는 항목이 있으면 실패한다.
//  - 비교 지점의 허용 목록에 이미 있던 항목(지난 변경 때 적은 이유)은 이번 변경의 이유로 치지 않는다. 아래 tools도 같다.
// 고정 시험이 기대는 도구 파일(WATCHED_TOOLS)이 달라졌으면, 허용 목록의 tools에 파일 이름과 이유를 적어야 통과한다.
//  - 적는 것은 신고일 뿐이고 승인이 아니다. 바뀐 내용 전체는 독립 검토가 본다. 그 지점에 없던 새 파일은 적지 않아도 된다.
// 기존 시험 파일에 더해진 줄은 통과하지만, 어디에 더해졌는지(사이에 끼어들었는지, 파일 끝에 덧붙었는지) 알린다. 판정은 바꾸지 않는다.
// 비교 지점을 주지 않았거나 찾을 수 없으면 통과로 치지 않고 '확인하지 못함'(2)으로 끝난다.
// 이 도구가 실행하는 것은 읽기만 하는 git 조회 둘뿐이다 (git diff, git show — 셸을 거치지 않고, 인자는 고정).
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findOnPath, withoutGitLocation } from "./check-tests-lib.mjs";

const USAGE = `쓰는 법: node tools/check-fixtures.mjs --base <git 지점> [옵션]
  --base <git 지점>    이 지점과 지금 폴더를 비교한다 (환경변수 CHECK_FIXTURES_BASE로도 줄 수 있다. PR의 자동 확인에서는 합쳐질 지점 HEAD^1)
  --root <폴더>        살펴볼 폴더 (기본: 지금 폴더)
끝나는 값: 0 문제 없음 · 1 있던 것이 고쳐지거나 사라짐 · 2 확인하지 못함 (통과로 치지 않는다)`;

const GOLDEN = /^test\/fixtures\/[^/]+-golden\.json$/; // 고정 파일
const ALLOWED = "test/fixtures/allowed-changes.json"; // 허용 목록
const BASELINE = "test/baseline.json"; // 기존 시험 파일의 이름이 적힌 기준선 파일
/** 동작을 찍고 비교하는 데 쓰는 도구 파일. 이것이 달라지면 고정 시험이 보는 것도 달라질 수 있다. */
export const WATCHED_TOOLS = ["tools/argv-case.mjs", "tools/fake-claude-script.cjs", "tools/check-fixtures.mjs", "tools/fake-bin.mjs", "tools/check-tests-lib.mjs"];
const BOM = String.fromCharCode(0xfeff); // 메모장 같은 편집기가 파일 맨 앞에 붙이는 보이지 않는 표시
const parseJson = (text) => JSON.parse(text.startsWith(BOM) ? text.slice(1) : text);
const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// ── 판단 부분 (파일을 읽거나 프로그램을 띄우지 않는다) ──────────────

// 고정 파일의 글에서 경우 묶음(cases)을 꺼낸다. 읽을 수 없거나 꼴이 다르면 null.
function casesOf(text) {
  try {
    const data = parseJson(String(text));
    return isPlain(data) && isPlain(data.cases) ? data.cases : null;
  } catch {
    return null;
  }
}

/**
 * 그 지점의 고정 파일(baseText)에 있던 경우가 지금(nowText)도 그대로인지 본다.
 * 돌려주는 것: { changed: 값이 달라진 경우의 이름들, removed: 사라진 경우의 이름들 } (그 지점에 적힌 순서대로)
 *  - 지금 파일에 덧붙은 경우는 세지 않는다. 칸의 순서, 들여쓰기, 설명(about)만 다른 것은 같은 것으로 본다.
 *  - 지금 파일이 없거나(null) 읽을 수 없으면, 있던 경우가 모두 사라진 것이다.
 *  - 그 지점의 파일을 읽을 수 없으면 null (비교하지 못함).
 */
export function goldenChanges(baseText, nowText) {
  const base = casesOf(baseText);
  if (!base) return null;
  const now = nowText === null || nowText === undefined ? null : casesOf(nowText);
  const changed = [];
  const removed = [];
  for (const [name, value] of Object.entries(base)) {
    if (!now || !Object.hasOwn(now, name)) removed.push(name);
    else if (!isDeepStrictEqual(value, now[name])) changed.push(name);
  }
  return { changed, removed };
}

// 글을 줄로 나눈다. 줄바꿈 방식(CRLF)과 파일 끝의 줄바꿈 하나는 줄의 내용으로 치지 않는다.
function linesOf(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.replace(/\r$/, ""));
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

const LCS_MAX_CELLS = 16_000_000; // 이보다 큰 비교는 표를 만들지 않고 앞에서부터 차례로 맞춰 본다

/**
 * 그 지점의 글(baseText)에 있던 줄 가운데, 지금 글(nowText)에 '같은 순서로' 남아 있지 않은 줄을 돌려준다.
 * 돌려주는 것: [{ line: 그 지점에서의 줄 번호(1부터), text: 그 줄 }]
 *  - 줄을 더하기만 했으면 빈 목록이다. 줄을 고친 것, 지운 것, 자리를 옮긴 것, 들여쓰기를 바꾼 것은 모두 '남아 있지 않은 줄'이다.
 *  - 같은 줄이 여러 번 있으면 그 개수만큼 남아 있어야 한다. 남은 것은 앞쪽 줄부터 짝지어 준다.
 *  - 남아 있는 줄을 가장 많이 찾는 짝짓기(가장 긴 공통 줄 순서)를 쓴다.
 */
export function removedLines(baseText, nowText) {
  const a = linesOf(baseText);
  const b = linesOf(nowText);
  // 앞과 뒤의 같은 줄들은 먼저 짝지어 둔다 (가운데만 비교하면 된다)
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  const out = [];
  const gone = (i) => out.push({ line: head + i + 1, text: a[head + i] });
  if (n === 0) return out;
  if (m === 0) {
    for (let i = 0; i < n; i++) gone(i);
    return out;
  }
  if ((n + 1) * (m + 1) > LCS_MAX_CELLS) {
    // 너무 큰 비교: 앞에서부터 차례로, 그 줄이 지금 글의 남은 부분에 있으면 짝짓는다.
    // 가장 많이 찾는 짝짓기는 아니어서 '남아 있지 않다'고 더 많이 알릴 수는 있어도, 사라진 줄을 놓치지는 않는다.
    let j = 0;
    for (let i = 0; i < n; i++) {
      const at = b.indexOf(a[head + i], head + j);
      if (at < 0 || at >= head + m) gone(i);
      else j = at - head + 1;
    }
    return out;
  }
  // len[i][j] = a의 i번째부터, b의 j번째부터 볼 때 같은 순서로 남아 있는 줄의 최대 개수
  const width = m + 1;
  const len = Math.max(n, m) < 65_535 ? new Uint16Array((n + 1) * width) : new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i * width + j] = a[head + i] === b[head + j] ? len[(i + 1) * width + j + 1] + 1 : Math.max(len[(i + 1) * width + j], len[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[head + i] === b[head + j]) {
      i++;
      j++;
    } else if (len[(i + 1) * width + j] >= len[i * width + j + 1]) {
      gone(i);
      i++;
    } else {
      j++;
    }
  }
  for (; i < n; i++) gone(i);
  return out;
}

/**
 * 그 지점의 글(baseText)에 비해 지금 글(nowText)에 더해진 줄의 번호(지금 글에서, 1부터)를 돌려준다.
 * 돌려주는 것: { inserted: 있던 줄 사이나 앞에 끼어든 줄, appended: 있던 줄이 모두 나온 뒤에 덧붙은 줄 }
 * 있던 줄을 고친 곳에 새로 생긴 줄은 끼어든 줄로 센다. 있던 마지막 줄이 남아 있지 않으면, 끝에 있는 줄도 끼어든 줄로 센다.
 */
export function addedLines(baseText, nowText) {
  const base = linesOf(baseText);
  const now = linesOf(nowText);
  const gone = new Set(removedLines(baseText, nowText).map((g) => g.line));
  // 남아 있는 줄을 지금 글의 앞에서부터 차례로 짝짓는다. 짝이 없는 줄이 더해진 줄이다.
  const paired = new Set();
  let end = 0; // 마지막으로 짝지은 줄의 번호
  base.forEach((line, i) => {
    if (gone.has(i + 1)) return;
    end = now.indexOf(line, end) + 1;
    paired.add(end);
  });
  if (gone.has(base.length)) end = now.length;
  const added = now.map((_, i) => i + 1).filter((n) => !paired.has(n));
  return { inserted: added.filter((n) => n <= end), appended: added.filter((n) => n > end) };
}

/** [3, 8, 9, 10] → '3, 8~10번째 줄' */
function linePlaces(numbers) {
  const spans = [];
  for (const n of numbers) {
    const last = spans[spans.length - 1];
    if (last && last[1] === n - 1) last[1] = n;
    else spans.push([n, n]);
  }
  return `${spans.map(([a, b]) => (a === b ? `${a}` : `${a}~${b}`)).join(", ")}번째 줄`;
}

/**
 * 허용 목록 파일의 글을 읽는다. 돌려주는 것: { cases, lines, problems }
 *   cases: [{ file: 고정 파일, case: 경우 이름, reason: 이유 }]   있던 경우의 값을 고친 것
 *   lines: [{ file: 시험 파일, line: 고치거나 지운 줄(그 지점에 있던 글 그대로), reason: 이유 }]
 *   problems: 꼴이 어긋난 곳 (글자 목록). 꼴이 어긋난 항목은 cases · lines에 넣지 않는다.
 * 파일이 없으면(null) 빈 목록이다.
 */
export function readAllowed(text) {
  const out = { cases: [], lines: [], problems: [] };
  if (text === null || text === undefined) return out;
  let data;
  try {
    data = parseJson(String(text));
  } catch {
    out.problems.push(`허용 목록(${ALLOWED})을 읽을 수 없습니다 (JSON이 아님).`);
    return out;
  }
  if (!isPlain(data)) {
    out.problems.push(`허용 목록(${ALLOWED})은 { "cases": [], "lines": [] } 꼴이어야 합니다.`);
    return out;
  }
  const filled = (v) => typeof v === "string" && v.trim() !== "";
  const read = (key, what, okEntry) => {
    if (!Array.isArray(data[key])) {
      out.problems.push(`허용 목록의 ${key}는 목록([])이어야 합니다.`);
      return;
    }
    data[key].forEach((entry, i) => {
      const where = `허용 목록의 ${key} ${i + 1}번째 항목`;
      if (!isPlain(entry)) out.problems.push(`${where}: { "file", "${what}", "reason" } 꼴이어야 합니다.`);
      else if (!filled(entry.file)) out.problems.push(`${where}: 파일 이름(file)이 없습니다.`);
      else if (!okEntry(entry)) out.problems.push(`${where}: ${what === "case" ? "경우 이름(case)이 없습니다." : "줄(line)은 글이어야 합니다."}`);
      else if (!filled(entry.reason)) out.problems.push(`${where}: 이유(reason)가 없습니다.`);
      else out[key].push({ file: entry.file, [what]: entry[what], reason: entry.reason });
    });
  };
  read("cases", "case", (e) => filled(e.case));
  read("lines", "line", (e) => typeof e.line === "string"); // 빈 줄을 지운 것도 적을 수 있다
  return out;
}

/**
 * 허용 목록의 tools 칸(도구 파일 변경 신고)을 읽는다. 돌려주는 것: { tools: [{ file, reason }], problems }
 * 칸이 없으면 신고가 없는 것이다. 파일을 읽을 수 없는 문제는 readAllowed가 알린다.
 */
export function readToolReports(text) {
  const out = { tools: [], problems: [] };
  let data = null;
  try {
    data = parseJson(String(text));
  } catch {
    return out;
  }
  if (!isPlain(data) || data.tools === undefined) return out;
  if (!Array.isArray(data.tools)) {
    out.problems.push("허용 목록의 tools는 목록([])이어야 합니다.");
    return out;
  }
  data.tools.forEach((entry, i) => {
    const where = `허용 목록의 tools ${i + 1}번째 항목`;
    if (!isPlain(entry) || typeof entry.file !== "string") out.problems.push(`${where}: { "file", "reason" } 꼴이어야 합니다.`);
    else if (!WATCHED_TOOLS.includes(entry.file)) out.problems.push(`${where}: 감시하는 도구 파일이 아닙니다 → ${entry.file}`);
    else if (typeof entry.reason !== "string" || !entry.reason.trim()) out.problems.push(`${where}: 이유(reason)가 없습니다.`);
    else if (out.tools.some((t) => t.file === entry.file)) out.problems.push(`${where}: 같은 파일을 두 번 적었습니다 → ${entry.file}`);
    else out.tools.push({ file: entry.file, reason: entry.reason });
  });
  return out;
}

// ── 도구 ──────────────────────────────────────────────

function parseArgs(argv) {
  const o = { root: process.cwd(), base: process.env.CHECK_FIXTURES_BASE || "", help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} 뒤에 값이 필요합니다.`);
      return v;
    };
    if (a === "--root") o.root = value();
    else if (a === "--base") o.base = value();
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`모르는 옵션: ${a}`);
  }
  return o;
}

const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// 그 지점의 기준선 파일에 이름이 적힌 시험 파일들 (tests와 added[].tests의 '파일 › 시험 이름'에서 파일만)
function guardedTestFiles(baselineText) {
  const data = parseJson(baselineText);
  const ids = [...(Array.isArray(data?.tests) ? data.tests : []), ...(Array.isArray(data?.added) ? data.added : []).flatMap((a) => (Array.isArray(a?.tests) ? a.tests : []))];
  const files = new Set();
  for (const id of ids) {
    const at = typeof id === "string" ? id.indexOf(" › ") : -1;
    if (at > 0) files.add(id.slice(0, at));
  }
  return files;
}

const SHOWN_LINES = 20; // 한 파일에서 보여 줄 줄의 수 (나머지는 개수만 알린다)

function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    console.log(USAGE);
    return 0;
  }
  const unknown = (why) => {
    console.error(`━━ 고정 파일 지킴이 ━━\n✖ 확인하지 못함: ${why}\n  있던 경우와 있던 시험 줄이 그대로인지 보지 못했습니다. 통과로 치지 않습니다.`);
    return 2;
  };

  let root;
  try {
    root = fs.realpathSync.native(path.resolve(o.root));
  } catch {
    return unknown(`폴더를 찾을 수 없습니다: ${o.root}`);
  }
  const base = o.base;
  if (!base) return unknown("비교 지점을 주지 않았습니다 (--base <git 지점> 또는 환경변수 CHECK_FIXTURES_BASE).");
  // 옵션처럼 생긴 이름, 범위(a..b), 파일을 가리키는 이름(a:b)은 git에 넘기지 않는다
  if (!/^[A-Za-z0-9][\w./~^-]*$/.test(base) || base.includes("..")) return unknown("비교 지점의 이름이 올바르지 않습니다.");
  const gitExe = findOnPath("git", process.env.PATH, { isFile });
  if (!gitExe) return unknown("git을 찾지 못했습니다.");

  // 읽기만 하는 git 조회. 이름만으로 실행하지 않고 PATH에서 찾은 전체 경로로 실행한다 (살펴보는 폴더 안의 git.exe가 실행되지 않게).
  // 물려받은 GIT_DIR 같은 변수는 빼고, 색인 파일을 고쳐 쓰지 않게 한다.
  const git = (args) => {
    const r = spawnSync(gitExe, args, {
      cwd: root,
      encoding: "utf8",
      env: { ...withoutGitLocation(process.env), GIT_OPTIONAL_LOCKS: "0" },
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
    return { ok: r.status === 0, out: r.stdout || "" };
  };
  // ① 그 지점과 지금 폴더 사이에 달라진 파일의 이름 (test 폴더 아래와 감시하는 도구 파일만. 이름 바꾸기는 '지움 + 더함'으로 본다)
  const diff = git(["-c", "core.fsmonitor=false", "diff", "--name-status", "-z", "--no-renames", "--relative", "--no-ext-diff", "--no-textconv", base, "--", "test", ...WATCHED_TOOLS]);
  if (!diff.ok) return unknown(`비교 지점(${base})과 비교하지 못했습니다 (그런 지점이 없거나, git으로 받은 폴더가 아닙니다).`);
  const status = new Map(); // 파일 → A(더함) | M(고침) | D(지움) …
  const parts = diff.out.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) status.set(parts[i + 1], parts[i][0]);
  // ② 그 지점의 파일 내용
  const show = (rel) => {
    const r = git(["show", "--no-textconv", `${base}:./${rel}`]);
    return r.ok ? r.out : null;
  };
  const now = (rel) => {
    try {
      return fs.readFileSync(path.join(root, ...rel.split("/")), "utf8");
    } catch {
      return null;
    }
  };
  const touched = (rel) => status.get(rel) === "M" || status.get(rel) === "D" || status.get(rel) === "T";

  const problems = [];
  const allowedShown = [];
  const allowed = readAllowed(now(ALLOWED));
  problems.push(...allowed.problems);
  const usedCases = new Set();
  const usedLines = new Set();
  // 지난 변경 때 적은 항목이 비교 지점에 그대로 있으면, 이번 변경의 이유로 치지 않는다 (한 번 적은 이유가 뒤의 변경까지 통과시키지 않게)
  const pastText = show(ALLOWED);
  if (pastText === null && touched(ALLOWED)) return unknown(`비교 지점(${base})의 ${ALLOWED}을(를) 읽지 못했습니다.`);
  const past = { ...readAllowed(pastText), tools: readToolReports(pastText).tools };
  const isPast = (kind, entry) => past[kind].some((p) => p.file === entry.file && p.case === entry.case && p.line === entry.line && p.reason.trim() === entry.reason.trim());
  const PAST_NOTE = "지난 변경 때 적은 이유가 그대로 있음 (이번 변경의 이유로 고쳐 적으세요)";

  // 고정 파일: 있던 경우가 그대로인지
  let goldenChecked = 0;
  for (const rel of [...status.keys()].filter((f) => GOLDEN.test(f) && touched(f)).sort()) {
    const before = show(rel);
    if (before === null) return unknown(`비교 지점(${base})의 ${rel}을(를) 읽지 못했습니다.`);
    const found = goldenChanges(before, now(rel));
    if (!found) return unknown(`비교 지점(${base})의 ${rel}이(가) 고정 파일 꼴이 아닙니다.`);
    goldenChecked += 1;
    for (const name of found.removed) problems.push(`${rel}: 있던 경우가 사라짐 → ${JSON.stringify(name)} (사라진 경우는 허용 목록에 적어도 통과하지 않습니다)`);
    for (const name of found.changed) {
      const at = allowed.cases.findIndex((e) => e.file === rel && e.case === name);
      if (at < 0) problems.push(`${rel}: 있던 경우의 값이 달라짐 → ${JSON.stringify(name)}`);
      else {
        usedCases.add(at);
        if (isPast("cases", allowed.cases[at])) problems.push(`${rel}: 있던 경우의 값이 또 달라졌는데 ${PAST_NOTE} → ${JSON.stringify(name)}`);
        else allowedShown.push(`${rel}의 ${JSON.stringify(name)} — 이유: ${allowed.cases[at].reason}`);
      }
    }
  }

  // 감시하는 도구 파일: 달라졌으면 신고돼 있는지 (그 지점에 없던 새 파일은 touched가 아니다)
  const reports = readToolReports(now(ALLOWED));
  problems.push(...reports.problems);
  const toolShown = [];
  for (const rel of WATCHED_TOOLS) {
    const report = reports.tools.find((t) => t.file === rel);
    if (touched(rel) && report && isPast("tools", report)) problems.push(`${rel}: 도구 파일이 또 달라졌는데 ${PAST_NOTE}`);
    else if (touched(rel) && report) toolShown.push(`${rel} — 이유: ${report.reason}`);
    else if (touched(rel)) problems.push(`${rel}: 고정 시험이 기대는 도구 파일이 달라졌는데 신고가 없음 (허용 목록의 tools에 파일 이름과 이유를 적으세요)`);
    else if (report) problems.push(`허용 목록: 실제로는 달라지지 않은 도구 파일 → ${rel}`);
  }

  // 기존 시험 파일: 있던 줄이 그대로인지. 어떤 파일이 '기존 시험 파일'인지는 그 지점의 기준선 파일이 정한다.
  let baselineText = null;
  if (touched(BASELINE)) {
    baselineText = show(BASELINE);
    if (baselineText === null) return unknown(`비교 지점(${base})의 ${BASELINE}을(를) 읽지 못했습니다.`);
  } else if (status.get(BASELINE) !== "A") {
    baselineText = now(BASELINE); // 달라지지 않았으면 지금 것이 곧 그 지점의 것이다 (없으면 지킬 시험 파일도 없다)
  }
  let guarded = new Set();
  if (baselineText !== null) {
    try {
      guarded = guardedTestFiles(baselineText);
    } catch {
      return unknown(`비교 지점(${base})의 ${BASELINE}을(를) 읽을 수 없습니다 (JSON이 아님).`);
    }
  }
  let testsChecked = 0;
  const addedShown = []; // 기존 시험 파일에 더해진 줄 (알리기만 하고 판정에는 넣지 않는다)
  for (const rel of [...guarded].filter(touched).sort()) {
    const before = show(rel);
    if (before === null) return unknown(`비교 지점(${base})의 ${rel}을(를) 읽지 못했습니다.`);
    testsChecked += 1;
    const after = now(rel);
    const plus = after === null ? { inserted: [], appended: [] } : addedLines(before, after);
    if (plus.inserted.length) addedShown.push(`${rel}: 사이에 끼어든 줄 ${plus.inserted.length}개 (${linePlaces(plus.inserted)})`);
    if (plus.appended.length) addedShown.push(`${rel}: 파일 끝에 덧붙은 줄 ${plus.appended.length}개 (${linePlaces(plus.appended)})`);
    const left = [];
    for (const gone of removedLines(before, after ?? "")) {
      const at = allowed.lines.findIndex((e) => e.file === rel && e.line === gone.text);
      if (at < 0) left.push(gone);
      else {
        if (usedLines.has(at)) continue;
        usedLines.add(at);
        if (isPast("lines", allowed.lines[at])) problems.push(`${rel}: 있던 줄이 또 고쳐지거나 사라졌는데 ${PAST_NOTE} → ${JSON.stringify(gone.text)}`);
        else allowedShown.push(`${rel}의 줄 ${JSON.stringify(gone.text)} — 이유: ${allowed.lines[at].reason}`);
      }
    }
    if (!left.length) continue;
    const head = after === null ? `${rel}: 기존 시험 파일이 사라짐 (있던 줄 ${left.length}개)` : `${rel}: 있던 줄 ${left.length}개가 고쳐지거나 사라짐`;
    const shown = left.slice(0, SHOWN_LINES).map((l) => `\n      ${l.line}번째 줄: ${l.text}`);
    problems.push(head + shown.join("") + (left.length > SHOWN_LINES ? `\n      … 그 밖에 ${left.length - SHOWN_LINES}줄` : ""));
  }

  // 허용 목록에만 있고 실제로는 달라지지 않은 항목
  allowed.cases.forEach((e, i) => {
    if (!usedCases.has(i)) problems.push(`허용 목록: 실제로는 값이 달라지지 않은 항목 → ${e.file}의 ${JSON.stringify(e.case)}`);
  });
  allowed.lines.forEach((e, i) => {
    if (!usedLines.has(i)) problems.push(`허용 목록: 실제로는 고쳐지거나 사라지지 않은 줄 → ${e.file}의 ${JSON.stringify(e.line)}`);
  });

  const lines = [`━━ 고정 파일 지킴이 (비교 지점: ${base}) ━━`];
  if (allowedShown.length) lines.push(`허용 목록에 적힌 변경 ${allowedShown.length}건`, ...allowedShown.map((t) => `  ▸ ${t}`));
  if (toolShown.length) lines.push(`신고된 도구 파일 변경 ${toolShown.length}건 (신고는 승인이 아닙니다. 바뀐 내용 전체를 독립 검토에서 확인하세요)`, ...toolShown.map((t) => `  ▸ ${t}`));
  if (addedShown.length) lines.push("기존 시험 파일에 더해진 줄 (판정에는 넣지 않습니다. 있던 검증을 건너뛰게 하지 않는지 독립 검토에서 확인하세요)", ...addedShown.map((t) => `  ▸ ${t}`));
  if (problems.length) lines.push(`✖ 문제 ${problems.length}건`, ...problems.map((t) => `  · ${t}`), `  승인된 변경이면 ${ALLOWED}에 이유와 함께 적으세요.`);
  else lines.push(`✔ 문제 없음 — 있던 경우와 있던 시험 줄이 그대로입니다 (달라진 고정 파일 ${goldenChecked}개 · 달라진 기존 시험 파일 ${testsChecked}개를 살펴봄)`);
  console.log(lines.join("\n"));
  return problems.length ? 1 : 0;
}

// 직접 실행했을 때만 돈다 (시험이 판단 부분만 불러 쓸 수 있게)
const direct = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (direct) process.exitCode = main(process.argv.slice(2));
