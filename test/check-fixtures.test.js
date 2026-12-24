// 고정 파일 지킴이(tools/check-fixtures.mjs) 시험.
// 이 도구는 합쳐질 지점과 지금을 비교해, 고정 파일(test/fixtures/*-golden.json)에 이미 있던 경우나
// 기존 시험 파일에 이미 있던 줄이 고쳐지거나 사라졌으면 실패한다 (덧붙이기는 통과, 고친 것은 허용 목록에 이유와 함께 적어야 통과).
// 도구를 돌려 보는 시험은 임시 폴더에 만든 작은 git 저장소에서 한다. 이 저장소의 파일은 읽기만 한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findOnPath, withoutGitLocation } from "../tools/check-tests-lib.mjs";
import { goldenChanges, readAllowed, removedLines } from "../tools/check-fixtures.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "check-fixtures.mjs");
const isFile = (f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
const gitExe = findOnPath("git", process.env.PATH, { isFile });
const needsGit = { skip: gitExe ? false : "git이 없음", timeout: 120_000 };

// ── 이 저장소의 고정 파일 폴더 ──────────────────────────
function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(full));
    else out.push(full);
  }
  return out;
}

test("기준 파일 폴더: 어떤 파일에도 CR 문자가 없다 (윈도우에서 받아도 줄바꿈이 바뀌지 않는다)", () => {
  const files = filesUnder(path.join(ROOT, "test", "fixtures"));
  assert.ok(files.length >= 3, "기준 파일 둘과 허용 목록이 있어야 한다");
  for (const file of files) {
    assert.equal(fs.readFileSync(file).includes(0x0d), false, `${path.relative(ROOT, file)}에 CR 문자가 있다`);
  }
});

test("기준 파일 폴더: .gitattributes에 줄바꿈을 바꾸지 말라는 줄이 있고, 있던 세 줄도 그대로다", () => {
  const lines = fs.readFileSync(path.join(ROOT, ".gitattributes"), "utf8").split("\n").map((l) => l.replace(/\r$/, ""));
  assert.equal(lines.filter((l) => l === "test/fixtures/** -text").length, 1, "test/fixtures/** -text 줄이 한 번 있어야 한다");
  for (const old of ["*.bat text eol=crlf", "*.ps1 text eol=crlf", "*.sh text eol=lf"]) assert.ok(lines.includes(old), `있던 줄: ${old}`);
});

test("허용 목록: 이 저장소의 허용 목록 파일은 정해진 꼴이다", () => {
  const got = readAllowed(fs.readFileSync(path.join(ROOT, "test", "fixtures", "allowed-changes.json"), "utf8"));
  assert.deepEqual(got.problems, []);
  assert.ok(Array.isArray(got.cases) && Array.isArray(got.lines));
});

// ── 판단 부분 (프로그램을 띄우지 않는다) ────────────────
const doc = (cases) => JSON.stringify({ about: ["설명"], cases }, null, 2);

test("경우 비교: 덧붙인 경우는 변경으로 치지 않고, 고치거나 지운 경우만 이름과 함께 돌려준다", () => {
  const base = doc({ 하나: { argv: ["-p", "x"] }, 둘: "글", 셋: [1, 2] });
  assert.deepEqual(goldenChanges(base, doc({ 하나: { argv: ["-p", "x"] }, 둘: "글", 셋: [1, 2], 넷: true })), { changed: [], removed: [] });
  assert.deepEqual(goldenChanges(base, doc({ 하나: { argv: ["-p", "y"] }, 둘: "글", 셋: [1, 2] })), { changed: ["하나"], removed: [] });
  assert.deepEqual(goldenChanges(base, doc({ 하나: { argv: ["-p", "x"] }, 셋: [2, 1] })), { changed: ["셋"], removed: ["둘"] });
});

test("경우 비교: 칸의 순서나 들여쓰기만 다른 것은 같은 것으로 본다", () => {
  const base = JSON.stringify({ cases: { 하나: { a: 1, b: [1, { c: 2, d: 3 }] } } });
  const now = JSON.stringify({ about: ["새 설명"], cases: { 하나: { b: [1, { d: 3, c: 2 }], a: 1 } } }, null, 4);
  assert.deepEqual(goldenChanges(base, now), { changed: [], removed: [] });
});

test("경우 비교: 지금 파일이 없거나 읽을 수 없으면 있던 경우가 모두 사라진 것으로 본다", () => {
  const base = doc({ 하나: 1, 둘: 2 });
  assert.deepEqual(goldenChanges(base, null), { changed: [], removed: ["하나", "둘"] });
  assert.deepEqual(goldenChanges(base, "{ 깨진 글"), { changed: [], removed: ["하나", "둘"] });
  assert.deepEqual(goldenChanges(base, JSON.stringify({ cases: [] })), { changed: [], removed: ["하나", "둘"] });
});

test("경우 비교: 그 지점의 파일을 읽을 수 없으면 비교하지 못했다고 알린다", () => {
  assert.equal(goldenChanges("{ 깨진 글", doc({ 하나: 1 })), null);
  assert.equal(goldenChanges(JSON.stringify({ about: [] }), doc({ 하나: 1 })), null);
});

test("줄 비교: 줄을 더하기만 하면 사라진 줄이 없다", () => {
  const base = "a\nb\nc\n";
  assert.deepEqual(removedLines(base, "a\nb\nc\nd\n"), []);
  assert.deepEqual(removedLines(base, "0\na\nx\nb\ny\nc\n"), []);
  assert.deepEqual(removedLines(base, base), []);
});

test("줄 비교: 고치거나 지운 줄을 그 지점의 줄 번호와 함께 돌려준다", () => {
  const base = "하나\n둘\n셋\n넷\n";
  assert.deepEqual(removedLines(base, "하나\n둘!\n셋\n넷\n"), [{ line: 2, text: "둘" }]);
  assert.deepEqual(removedLines(base, "하나\n넷\n"), [{ line: 2, text: "둘" }, { line: 3, text: "셋" }]);
  assert.deepEqual(removedLines(base, ""), [{ line: 1, text: "하나" }, { line: 2, text: "둘" }, { line: 3, text: "셋" }, { line: 4, text: "넷" }]);
});

test("줄 비교: 줄의 자리를 옮긴 것, 들여쓰기를 바꾼 것도 고친 것으로 본다", () => {
  assert.deepEqual(removedLines("a\nb\nc\n", "b\nc\na\n"), [{ line: 1, text: "a" }]);
  assert.deepEqual(removedLines("test(() => {\n  a();\n});\n", "describe(() => {\n  test(() => {\n    a();\n  });\n});\n"), [
    { line: 1, text: "test(() => {" },
    { line: 2, text: "  a();" },
  ]);
});

test("줄 비교: 같은 줄이 여러 번 있으면 그 개수만큼 남아 있어야 한다", () => {
  assert.deepEqual(removedLines("});\nx\n});\n", "});\nx\n"), [{ line: 3, text: "});" }]);
  assert.deepEqual(removedLines("x\nx\nx\n", "x\n"), [{ line: 2, text: "x" }, { line: 3, text: "x" }]);
});

test("줄 비교: 줄바꿈 방식(CRLF)이나 파일 끝의 줄바꿈만 달라진 것은 고친 것으로 보지 않는다", () => {
  assert.deepEqual(removedLines("a\nb\n", "a\r\nb\r\n"), []);
  assert.deepEqual(removedLines("a\r\nb\r\n", "a\nb"), []);
  assert.deepEqual(removedLines("a\nb", "a\nb\n"), []);
});

test("줄 비교: 빈 줄을 지운 것도 고친 것으로 본다", () => {
  assert.deepEqual(removedLines("a\n\nb\n", "a\nb\n"), [{ line: 2, text: "" }]);
});

test("허용 목록 읽기: 꼴이 어긋나거나 이유가 없는 항목은 문제로 알린다", () => {
  const ok = readAllowed(JSON.stringify({ about: [], cases: [{ file: "test/fixtures/a-golden.json", case: "하나", reason: "이유" }], lines: [{ file: "test/a.test.js", line: "  x();", reason: "이유" }] }));
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.cases.length, 1);
  assert.equal(ok.lines.length, 1);
  assert.equal(readAllowed("{ 깨진 글").problems.length, 1);
  assert.equal(readAllowed(JSON.stringify([])).problems.length, 1);
  assert.equal(readAllowed(JSON.stringify({ cases: {}, lines: [] })).problems.length, 1);
  assert.equal(readAllowed(JSON.stringify({ cases: [{ file: "f", case: "하나", reason: "  " }], lines: [] })).problems.length, 1, "이유가 빈 항목");
  assert.equal(readAllowed(JSON.stringify({ cases: [{ file: "f", reason: "이유" }], lines: [] })).problems.length, 1, "경우 이름이 없는 항목");
  assert.equal(readAllowed(JSON.stringify({ cases: [], lines: [{ file: "f", line: 3, reason: "이유" }] })).problems.length, 1, "줄이 글이 아닌 항목");
  assert.equal(readAllowed(JSON.stringify({ cases: [], lines: [{ file: "f", line: "", reason: "이유" }] })).problems.length, 0, "빈 줄을 지운 것도 적을 수 있다");
});

test("허용 목록 읽기: 파일이 없으면 빈 목록이다", () => {
  assert.deepEqual(readAllowed(null), { cases: [], lines: [], problems: [] });
});

// ── 도구를 실제로 돌려 본다 (임시 저장소) ───────────────
const GOLDEN = "test/fixtures/sample-golden.json";
const ALLOWED = "test/fixtures/allowed-changes.json";
const OLD_TEST = "test/old.test.js";
const ADDED_TEST = "test/added.test.js";
const HELPER = "test/helper.txt";
const ORIGINAL = {
  [GOLDEN]: doc({ "기본/work": { calls: [{ role: "오너", argv: ["-p", "--max-turns", "30"] }] }, "카드/!상태": { 제목: "📋 현재 상태" } }),
  [ALLOWED]: JSON.stringify({ about: [], cases: [], lines: [] }, null, 2),
  "test/baseline.json": JSON.stringify({ tests: [`${OLD_TEST} › 하나`, `${OLD_TEST} › 둘`], added: [{ task: "0-1", tests: [`${ADDED_TEST} › 셋`] }] }, null, 2),
  [OLD_TEST]: 'import test from "node:test";\ntest("하나", () => {\n  check(1);\n});\ntest("둘", () => {\n  check(2);\n});\n',
  [ADDED_TEST]: 'import test from "node:test";\ntest("셋", () => {\n  check(3);\n});\n',
  [HELPER]: "도우미 파일\n둘째 줄\n",
  "README.md": "시험용 저장소\n",
};

let repo = null;
const cleanup = [];
test.after(() => {
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const put = (dir, rel, text) => {
  const file = path.join(dir, ...rel.split("/"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const git = (dir, ...args) => {
  const r = spawnSync(gitExe, ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    encoding: "utf8",
    env: withoutGitLocation(process.env),
    windowsHide: true,
    timeout: 60_000,
  });
  assert.equal(r.status, 0, `git ${args.join(" ")}\n${r.stdout}${r.stderr}`);
  return r.stdout;
};
// 시험마다 처음 상태로 되돌린 같은 저장소를 쓴다 (저장소를 한 번만 만든다).
function freshRepo() {
  if (!repo) {
    repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "check-fixtures-")));
    cleanup.push(repo);
    for (const [rel, text] of Object.entries(ORIGINAL)) put(repo, rel, text);
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
  } else {
    for (const rel of ["test/new.test.js", "test/fixtures/new-golden.json"]) fs.rmSync(path.join(repo, ...rel.split("/")), { force: true });
    for (const [rel, text] of Object.entries(ORIGINAL)) put(repo, rel, text);
  }
  return repo;
}
// 도구를 돌린다. 돌려주는 것: { code, out }
function tool(dir, args = ["--base", "HEAD"], env = {}) {
  const base = withoutGitLocation(process.env);
  for (const name of Object.keys(base)) if (/^CHECK_FIXTURES_BASE$/i.test(name)) delete base[name];
  const r = spawnSync(process.execPath, [TOOL, "--root", dir, ...args], { cwd: dir, encoding: "utf8", env: { ...base, ...env }, windowsHide: true, timeout: 60_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
const allow = (entries) => JSON.stringify({ about: [], cases: [], lines: [], ...entries }, null, 2);
const withCase = (name, value) => {
  const d = JSON.parse(ORIGINAL[GOLDEN]);
  if (value === undefined) delete d.cases[name];
  else d.cases[name] = value;
  return JSON.stringify(d, null, 2);
};

test("도구: 아무것도 바꾸지 않았으면 통과한다", needsGit, () => {
  const r = tool(freshRepo());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /문제 없음/);
});

test("도구: 고정 파일에 새 경우를 덧붙이면 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("기본/schedule", { calls: [] }));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
});

test("도구: 있던 경우를 고치면 실패하고, 어느 파일의 어느 경우인지 알려 준다", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("기본/work", { calls: [{ role: "오너", argv: ["-p", "--max-turns", "31"] }] }));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(GOLDEN), r.out);
  assert.ok(r.out.includes("기본/work"), r.out);
  assert.ok(!r.out.includes("카드/!상태"), "달라지지 않은 경우는 적지 않는다");
});

test("도구: 고친 경우와 이유를 허용 목록에 적으면 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("기본/work", { calls: [] }));
  put(dir, ALLOWED, allow({ cases: [{ file: GOLDEN, case: "기본/work", reason: "승인된 바뀐 뒤" }] }));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("기본/work") && r.out.includes("승인된 바뀐 뒤"), "허용한 변경과 그 이유를 보여 준다");
});

test("도구: 허용 목록에만 있고 실제로는 달라지지 않은 항목이 있으면 실패한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, ALLOWED, allow({ cases: [{ file: GOLDEN, case: "카드/!상태", reason: "쓸데없는 항목" }] }));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("카드/!상태"), r.out);
  const dir2 = freshRepo();
  put(dir2, ALLOWED, allow({ lines: [{ file: OLD_TEST, line: "  check(1);", reason: "쓸데없는 항목" }] }));
  assert.equal(tool(dir2).code, 1);
});

test("도구: 있던 경우를 지우면 실패한다 (허용 목록에 적어도 통과하지 않는다)", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("카드/!상태", undefined));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("카드/!상태"), r.out);
  put(dir, ALLOWED, allow({ cases: [{ file: GOLDEN, case: "카드/!상태", reason: "지우고 싶음" }] }));
  assert.equal(tool(dir).code, 1, "지운 경우는 허용 목록으로 통과시킬 수 없다");
});

test("도구: 고정 파일을 통째로 지우거나 읽을 수 없게 만들면 실패한다", needsGit, () => {
  const dir = freshRepo();
  fs.rmSync(path.join(dir, ...GOLDEN.split("/")));
  const gone = tool(dir);
  assert.equal(gone.code, 1, gone.out);
  assert.ok(gone.out.includes("기본/work") && gone.out.includes("카드/!상태"), gone.out);
  put(dir, GOLDEN, "{ 깨진 글");
  assert.equal(tool(dir).code, 1);
});

test("도구: 기존 시험 파일의 줄을 고치면 실패하고, 그 줄을 허용 목록에 적으면 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, OLD_TEST, ORIGINAL[OLD_TEST].replace("  check(1);", "  check(1, { loose: true });"));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(OLD_TEST) && r.out.includes("check(1);"), r.out);
  put(dir, ALLOWED, allow({ lines: [{ file: OLD_TEST, line: "  check(1);", reason: "승인된 한 줄" }] }));
  const ok = tool(dir);
  assert.equal(ok.code, 0, ok.out);
});

test("도구: 뒤에 더해진 시험 파일(added에 적힌 파일)의 줄도 지킨다", needsGit, () => {
  const dir = freshRepo();
  put(dir, ADDED_TEST, ORIGINAL[ADDED_TEST].replace("  check(3);\n", ""));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(ADDED_TEST), r.out);
});

test("도구: 기존 시험 파일에 줄을 더하기만 하면 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, OLD_TEST, `${ORIGINAL[OLD_TEST]}test("새 시험", () => {\n  check(9);\n});\n`.replace('test("둘"', '// 설명 한 줄\ntest("둘"'));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
});

test("도구: 기존 시험 파일을 지우면 실패한다", needsGit, () => {
  const dir = freshRepo();
  fs.rmSync(path.join(dir, ...OLD_TEST.split("/")));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(OLD_TEST), r.out);
});

test("도구: 기준선 파일에 이름이 없는 파일은 고쳐도 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, HELPER, "도우미 파일을 고침\n");
  put(dir, "README.md", "고침\n");
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
});

test("도구: 새 고정 파일과 새 시험 파일을 더하는 것은 통과한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, "test/fixtures/new-golden.json", doc({ 새것: 1 }));
  put(dir, "test/new.test.js", 'import test from "node:test";\ntest("새것", () => {});\n');
  git(dir, "add", "-N", "test/fixtures/new-golden.json", "test/new.test.js");
  try {
    const r = tool(dir);
    assert.equal(r.code, 0, r.out);
  } finally {
    git(dir, "rm", "-q", "--cached", "test/fixtures/new-golden.json", "test/new.test.js");
  }
});

test("도구: 허용 목록에 이유가 없는 항목이 있으면 실패한다", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("기본/work", { calls: [] }));
  put(dir, ALLOWED, allow({ cases: [{ file: GOLDEN, case: "기본/work", reason: "" }] }));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
});

test("도구: 비교 지점을 찾을 수 없으면 통과로 치지 않고 '확인하지 못함'으로 끝난다", needsGit, () => {
  const r = tool(freshRepo(), ["--base", "no-such-branch"]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /확인하지 못함/);
  assert.doesNotMatch(r.out, /문제 없음/);
});

test("도구: 비교 지점을 주지 않으면 '확인하지 못함'으로 끝난다", needsGit, () => {
  const r = tool(freshRepo(), []);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /확인하지 못함/);
});

test("도구: 비교 지점은 환경변수(CHECK_FIXTURES_BASE)로도 줄 수 있다", needsGit, () => {
  const dir = freshRepo();
  put(dir, GOLDEN, withCase("기본/work", { calls: [] }));
  assert.equal(tool(dir, [], { CHECK_FIXTURES_BASE: "HEAD" }).code, 1);
  assert.equal(tool(freshRepo(), [], { CHECK_FIXTURES_BASE: "HEAD" }).code, 0);
});

test("도구: 비교 지점의 이름이 옵션처럼 생겼거나 이상한 글자가 있으면 git에 넘기지 않는다", needsGit, () => {
  const dir = freshRepo();
  for (const bad of ["--output=owned.txt", "-p", "HEAD;echo", "HEAD HEAD", "HEAD..HEAD", "HEAD:test"]) {
    const r = tool(dir, [], { CHECK_FIXTURES_BASE: bad });
    assert.equal(r.code, 2, `${bad}\n${r.out}`);
    assert.match(r.out, /확인하지 못함/, bad);
  }
  assert.equal(fs.existsSync(path.join(dir, "owned.txt")), false);
});

test("도구: git을 찾지 못하면 '확인하지 못함'으로 끝난다", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "check-fixtures-nogit-")));
  cleanup.push(dir);
  const empty = path.join(dir, "empty-path");
  fs.mkdirSync(empty);
  const env = { PATH: empty, Path: empty };
  const r = tool(dir, ["--base", "HEAD"], env);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /확인하지 못함/);
});

import { WATCHED_TOOLS, addedLines, readToolReports } from "../tools/check-fixtures.mjs";

// ── 도구 파일 감시 (0-2의 기록 · 비교에 쓰는 도구 파일 다섯 개) ──
// 동작을 찍거나 비교하는 도구를 고치면 고정 시험의 뜻이 달라질 수 있다. 그래서 고친 것을 허용 목록의 tools에 이유와 함께 적어야 한다.
// 적는 것은 신고일 뿐이고 승인이 아니다 (바뀐 내용 전체는 독립 검토가 본다).
const FAKE_TOOL = "tools/fake-claude-script.cjs"; // 감시하는 파일
const OTHER_TOOL = "tools/selftest.mjs"; // 감시하지 않는 파일
const TOOL_FILES = { [FAKE_TOOL]: "// 가짜\nanswer(1);\n", [OTHER_TOOL]: "// 점검\n" };
let toolRepoDir = null;
function toolRepo() {
  if (!toolRepoDir) {
    toolRepoDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "check-fixtures-tools-")));
    cleanup.push(toolRepoDir);
    for (const [rel, text] of Object.entries({ ...ORIGINAL, ...TOOL_FILES })) put(toolRepoDir, rel, text);
    git(toolRepoDir, "init", "-q");
    git(toolRepoDir, "add", "-A");
    git(toolRepoDir, "commit", "-q", "-m", "base");
  } else {
    git(toolRepoDir, "rm", "-q", "--cached", "--ignore-unmatch", "tools/argv-case.mjs");
    fs.rmSync(path.join(toolRepoDir, "tools", "argv-case.mjs"), { force: true });
    for (const [rel, text] of Object.entries({ ...ORIGINAL, ...TOOL_FILES })) put(toolRepoDir, rel, text);
  }
  return toolRepoDir;
}
const reported = (file, reason = "선택 기능을 더함") => allow({ tools: [{ file, reason }] });

test("도구 파일 감시: 감시하는 도구를 고치고 신고하지 않으면 실패하고, 어느 파일인지 알려 준다", needsGit, () => {
  const dir = toolRepo();
  put(dir, FAKE_TOOL, "// 가짜\nanswer(2);\n");
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(FAKE_TOOL), r.out);
});

test("도구 파일 감시: 줄을 더하기만 해도 신고하지 않으면 실패한다", needsGit, () => {
  const dir = toolRepo();
  put(dir, FAKE_TOOL, `${TOOL_FILES[FAKE_TOOL]}answer(3);\n`);
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(FAKE_TOOL), r.out);
});

test("도구 파일 감시: 고친 파일과 이유를 신고하면 통과하고, 이유와 함께 승인이 아니라고 보여 준다", needsGit, () => {
  const dir = toolRepo();
  put(dir, FAKE_TOOL, "// 가짜\nanswer(2);\n");
  put(dir, ALLOWED, reported(FAKE_TOOL, "표준 입력이 닫히는지 보는 기능"));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes(FAKE_TOOL) && r.out.includes("표준 입력이 닫히는지 보는 기능"), r.out);
  assert.match(r.out, /승인이 아닙니다/);
});

test("도구 파일 감시: 신고만 있고 실제로는 달라지지 않았으면 실패한다", needsGit, () => {
  const dir = toolRepo();
  put(dir, ALLOWED, reported(FAKE_TOOL));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(FAKE_TOOL), r.out);
});

test("도구 파일 감시: 지난 변경 때 적은 신고가 그대로 남아 있으면, 새 변경의 신고로 치지 않는다", needsGit, () => {
  const dir = toolRepo();
  // 신고와 함께 고친 것이 이미 합쳐진 지점을 만든다
  put(dir, FAKE_TOOL, "// 가짜\nanswer(2);\n");
  put(dir, ALLOWED, reported(FAKE_TOOL, "지난 변경의 이유"));
  git(dir, "commit", "-q", "-a", "-m", "merged");
  try {
    put(dir, FAKE_TOOL, "// 가짜\nanswer(3);\n");
    const stale = tool(dir);
    assert.equal(stale.code, 1, stale.out);
    assert.ok(stale.out.includes(FAKE_TOOL) && /지난 변경/.test(stale.out), stale.out);
    put(dir, ALLOWED, reported(FAKE_TOOL, " 지난 변경의 이유 "));
    assert.equal(tool(dir).code, 1, "앞뒤 공백만 다른 이유는 새 이유가 아니다");
    put(dir, ALLOWED, reported(FAKE_TOOL, "이번 변경의 이유"));
    const fresh = tool(dir);
    assert.equal(fresh.code, 0, fresh.out);
  } finally {
    git(dir, "reset", "-q", "HEAD~1");
  }
});

test("도구 파일 감시: 이유가 없거나, 감시하지 않는 파일을 적었거나, 두 번 적었으면 실패한다", needsGit, () => {
  const dir = toolRepo();
  put(dir, FAKE_TOOL, "// 가짜\nanswer(2);\n");
  put(dir, ALLOWED, reported(FAKE_TOOL, " "));
  const noReason = tool(dir);
  assert.equal(noReason.code, 1, noReason.out);
  assert.match(noReason.out, /이유\(reason\)/);
  put(dir, FAKE_TOOL, TOOL_FILES[FAKE_TOOL]);
  put(dir, OTHER_TOOL, "// 점검 2\n");
  put(dir, ALLOWED, reported(OTHER_TOOL));
  const notWatched = tool(dir);
  assert.equal(notWatched.code, 1, notWatched.out);
  assert.ok(notWatched.out.includes(OTHER_TOOL), notWatched.out);
  // 꼴만 보는 부분 (프로그램을 띄우지 않는다)
  const one = { file: FAKE_TOOL, reason: "이유" };
  assert.deepEqual(readToolReports(allow({ tools: [one] })), { tools: [one], problems: [] });
  assert.deepEqual(readToolReports(allow({})), { tools: [], problems: [] }, "tools 칸이 없으면 신고가 없는 것이다");
  assert.deepEqual(readToolReports(null), { tools: [], problems: [] });
  for (const tools of [{}, ["글"], [{ reason: "이유" }], [one, one]]) assert.equal(readToolReports(allow({ tools })).problems.length, 1, JSON.stringify(tools));
});

test("도구 파일 감시: 감시하는 도구를 지우면 실패한다", needsGit, () => {
  const dir = toolRepo();
  fs.rmSync(path.join(dir, ...FAKE_TOOL.split("/")));
  const r = tool(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(FAKE_TOOL), r.out);
});

test("도구 파일 감시: 감시하지 않는 파일을 고친 것은 통과하고, 감시하는 파일은 정해진 다섯 개다", needsGit, () => {
  const dir = toolRepo();
  put(dir, OTHER_TOOL, "// 점검 2\n");
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual([...WATCHED_TOOLS].sort(), ["tools/argv-case.mjs", "tools/check-fixtures.mjs", "tools/check-tests-lib.mjs", "tools/fake-bin.mjs", FAKE_TOOL].sort());
  for (const rel of WATCHED_TOOLS) assert.ok(isFile(path.join(ROOT, ...rel.split("/"))), `이 저장소에 없는 파일을 감시하고 있다: ${rel}`);
});

test("도구 파일 감시: 합쳐질 지점에 없던 새 도구 파일은 신고하지 않아도 통과한다", needsGit, () => {
  const dir = toolRepo();
  put(dir, "tools/argv-case.mjs", "// 새 도구\n");
  git(dir, "add", "tools/argv-case.mjs");
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
});

// ── 기존 시험 파일에 더해진 줄 알림 (판정은 바꾸지 않는다) ──
test("더해진 줄 알림: 사이에 끼어든 줄은 파일 이름과 줄 번호를 알리고, 판정은 통과다", needsGit, () => {
  const dir = freshRepo();
  put(dir, OLD_TEST, ORIGINAL[OLD_TEST].replace("  check(2);", "  if (skip) return;\n  check(2);"));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /test\/old\.test\.js: 사이에 끼어든 줄 1개 \(6번째 줄\)/);
  assert.doesNotMatch(r.out, /끝에 덧붙은 줄/);
});

test("더해진 줄 알림: 파일 끝에 덧붙은 줄은 끼어든 줄과 구분하고, 둘 다 있으면 따로 센다", needsGit, () => {
  const more = 'test("새 시험", () => {\n  check(9);\n});\n';
  const dir = freshRepo();
  put(dir, OLD_TEST, ORIGINAL[OLD_TEST] + more);
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /test\/old\.test\.js: 파일 끝에 덧붙은 줄 3개 \(8~10번째 줄\)/);
  assert.doesNotMatch(r.out, /끼어든 줄/);
  // 마지막 줄이 있던 줄('});')과 같아도, 덧붙은 것을 끼어든 것으로 세지 않는다
  const both = addedLines(ORIGINAL[OLD_TEST], ORIGINAL[OLD_TEST].replace("  check(1);", "  stub();\n  check(1);") + more);
  assert.deepEqual(both, { inserted: [3], appended: [9, 10, 11] });
  // 있던 줄을 고친 파일에서도, 고친 자리에 새로 생긴 줄을 센다
  assert.deepEqual(addedLines("a\nb\nc\n", "a\nB\nc\n\n"), { inserted: [2], appended: [4] });
  assert.deepEqual(addedLines("a\r\nb\r\n", "a\nb"), { inserted: [], appended: [] });
  // 있던 마지막 줄을 고쳤거나 파일을 통째로 바꾼 것은 '덧붙은 줄'이 아니다
  assert.deepEqual(addedLines("a\nb\n", "a\nB\nc\n"), { inserted: [2, 3], appended: [] });
  assert.deepEqual(addedLines("a\nb\n", "x\ny\n"), { inserted: [1, 2], appended: [] });
  // 비교할 것이 아주 많아도 있던 줄을 더해진 줄로 세지 않는다
  const many = Array.from({ length: 4001 }, (_, i) => String(i + 1));
  const moved = ["4000", ...many.slice(0, 4000), "X", "4001"];
  assert.deepEqual(addedLines(many.join("\n"), moved.join("\n")), { inserted: [1, 4002], appended: [] });
});

test("더해진 줄 알림: 더해진 줄이 없으면 알리지 않는다", needsGit, () => {
  const dir = freshRepo();
  put(dir, HELPER, "기준선에 이름이 없는 파일\n둘\n셋\n");
  // 기존 시험 파일에서 줄을 지우기만 한 것도 '더해진 줄'은 아니다
  put(dir, OLD_TEST, ORIGINAL[OLD_TEST].replace("  check(1);\n", ""));
  put(dir, ALLOWED, allow({ lines: [{ file: OLD_TEST, line: "  check(1);", reason: "승인된 한 줄" }] }));
  const r = tool(dir);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /달라진 기존 시험 파일 1개/);
  assert.doesNotMatch(r.out, /끼어든 줄|덧붙은 줄/);
});

test("더해진 줄 알림: 다른 문제가 있어 실패할 때도 알리고, 알림 때문에 판정이 바뀌지 않는다", needsGit, () => {
  const dir = freshRepo();
  put(dir, OLD_TEST, ORIGINAL[OLD_TEST].replace("  check(1);", "  check(1, loose);") + "// 끝\n");
  const bad = tool(dir);
  assert.equal(bad.code, 1, bad.out);
  assert.match(bad.out, /문제 1건/);
  assert.match(bad.out, /사이에 끼어든 줄 1개 \(3번째 줄\)/);
  assert.match(bad.out, /파일 끝에 덧붙은 줄 1개 \(8번째 줄\)/);
  put(dir, ALLOWED, allow({ lines: [{ file: OLD_TEST, line: "  check(1);", reason: "승인된 한 줄" }] }));
  assert.equal(tool(dir).code, 0);
});

// ── 지난 변경 때 적은 항목 (고정 값 · 시험 줄) ──
// 한 번 적은 이유가 다음 변경까지 통과시키지 않게, 비교 지점에 이미 있던 항목은 이번 변경의 이유로 치지 않는다.
test("지난 항목: 고정 값을 또 고쳤는데 지난 이유가 그대로면 실패하고, 이번 이유로 고쳐 적으면 통과한다", needsGit, () => {
  const dir = toolRepo();
  const entry = (reason) => allow({ cases: [{ file: GOLDEN, case: "기본/work", reason }] });
  put(dir, GOLDEN, withCase("기본/work", { calls: [1] }));
  put(dir, ALLOWED, entry("지난 변경의 이유"));
  git(dir, "commit", "-q", "-a", "-m", "merged");
  try {
    put(dir, GOLDEN, withCase("기본/work", { calls: [2] }));
    put(dir, ALLOWED, entry("지난 변경의 이유 "));
    const stale = tool(dir);
    assert.equal(stale.code, 1, stale.out);
    assert.match(stale.out, /문제 1건/);
    assert.ok(stale.out.includes("기본/work") && /지난 변경/.test(stale.out), stale.out);
    put(dir, ALLOWED, entry("이번 변경의 이유"));
    const fresh = tool(dir);
    assert.equal(fresh.code, 0, fresh.out);
    assert.ok(fresh.out.includes("이번 변경의 이유"), fresh.out);
  } finally {
    git(dir, "reset", "-q", "HEAD~1");
  }
});

test("지난 항목: 시험 줄을 또 고쳤는데 지난 이유가 그대로면 실패하고, 이번 이유로 고쳐 적으면 통과한다", needsGit, () => {
  const dir = toolRepo();
  const line = "  check(1);";
  const entry = (reason) => allow({ lines: [{ file: OLD_TEST, line, reason }] });
  // 지난 변경 때 적은 항목이 비교 지점의 허용 목록에 남아 있다
  put(dir, ALLOWED, entry("지난 변경의 이유"));
  git(dir, "commit", "-q", "-a", "-m", "merged");
  try {
    put(dir, OLD_TEST, ORIGINAL[OLD_TEST].replace(`${line}\n`, ""));
    const stale = tool(dir);
    assert.equal(stale.code, 1, stale.out);
    assert.match(stale.out, /문제 1건/);
    assert.ok(stale.out.includes(OLD_TEST) && /지난 변경/.test(stale.out), stale.out);
    put(dir, ALLOWED, entry("이번 변경의 이유"));
    const fresh = tool(dir);
    assert.equal(fresh.code, 0, fresh.out);
  } finally {
    git(dir, "reset", "-q", "HEAD~1");
  }
});
