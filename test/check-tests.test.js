// 시험 결과표 도구(tools/check-tests.mjs) 시험: npm test
// 있던 시험이 사라지거나, 사유 없이 건너뛰거나, 돌던 시험이 건너뜀으로 바뀌거나,
// 기준선 파일(test/baseline.json)을 덧붙이기 말고 고치면 잡아내는지 확인한다.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { addNew, checkAppendOnly, classify, compare, countProblems, findOnPath, formatReport, validateBaseline, withoutGitLocation } from "../tools/check-tests-lib.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(repo, "tools", "check-tests.mjs");

// ── 결과 분류 ─────────────────────────────────────────
const ROOT = path.join(os.tmpdir(), "check-tests-no-such-root");
const F = (...names) => path.join(ROOT, "test", ...names);
const ev = (e, file, name, extra = {}) => ({ e, file, name, nesting: 0, ...extra });

test("결과 분류: 통과·실패·건너뜀·할 일을 나누고, 묶음(suite)은 세지 않는다", () => {
  const f = F("a.test.js");
  const r = classify(
    [
      ev("start", f, "통과"),
      ev("pass", f, "통과", { kind: "test" }),
      ev("pass", f, "사유 있음", { kind: "test", skip: " 윈도우에서만 " }),
      ev("pass", f, "사유 없음", { kind: "test", skip: true }),
      ev("pass", f, "빈 사유", { kind: "test", skip: "  " }),
      ev("fail", f, "실패", { kind: "test", failure: "testCodeFailure" }),
      ev("fail", f, "시간 초과", { kind: "test", failure: "testTimeoutFailure" }),
      ev("fail", f, "할 일", { kind: "test", todo: true }),
      ev("pass", f, "묶음", { kind: "suite" }),
    ],
    ROOT,
  );
  assert.deepEqual(
    r.tests.map((t) => [t.id, t.status, t.reason]),
    [
      ["test/a.test.js › 통과", "pass", ""],
      ["test/a.test.js › 사유 있음", "skip", "윈도우에서만"],
      ["test/a.test.js › 사유 없음", "skip", ""],
      ["test/a.test.js › 빈 사유", "skip", ""],
      ["test/a.test.js › 실패", "fail", ""],
      ["test/a.test.js › 시간 초과", "fail", ""],
      ["test/a.test.js › 할 일", "todo", ""],
    ],
  );
  assert.deepEqual(r.counts, { tests: 7, pass: 1, fail: 2, skip: 3, todo: 1 });
  assert.deepEqual(r.suites, [], "보통 묶음은 문제 삼지 않는다");
});

test("결과 분류: 이름이 같은 시험은 순번으로, 안쪽 시험은 바깥 이름을 붙여 구분한다", () => {
  const f = F("b.test.js");
  const r = classify(
    [
      ev("start", f, "같은 이름"),
      ev("pass", f, "같은 이름", { kind: "test" }),
      ev("start", f, "같은 이름"),
      ev("pass", f, "같은 이름", { kind: "test" }),
      ev("start", f, "부모"),
      ev("start", f, "자식", { nesting: 1 }),
      ev("pass", f, "자식", { nesting: 1, kind: "test" }),
      ev("pass", f, "부모", { kind: "test" }),
      ev("start", f, "묶음"),
      ev("start", f, "자식", { nesting: 1 }),
      ev("pass", f, "자식", { nesting: 1, kind: "test" }),
      ev("pass", f, "묶음", { kind: "suite" }),
      ev("pass", F("c.test.js"), "같은 이름", { kind: "test" }),
    ],
    ROOT,
  );
  assert.deepEqual(
    r.tests.map((t) => t.id),
    [
      "test/b.test.js › 같은 이름",
      "test/b.test.js › 같은 이름 #2",
      "test/b.test.js › 부모 › 자식",
      "test/b.test.js › 부모",
      "test/b.test.js › 묶음 › 자식",
      "test/c.test.js › 같은 이름",
    ],
  );
});

test("결과 분류: 파일 위치가 주소(file://) 모양으로 와도 같은 이름표가 된다 (Node.js 버전에 따라 다름)", () => {
  const url = pathToFileURL(F("u.test.js")).href;
  assert.ok(url.startsWith("file://"), url);
  const r = classify([ev("start", url, "주소로 온 시험"), ev("pass", url, "주소로 온 시험", { kind: "test" }), ev("pass", undefined, "위치 없음", { kind: "test" })], ROOT);
  assert.deepEqual(
    r.tests.map((t) => t.id),
    ["test/u.test.js › 주소로 온 시험", "(파일 모름) › 위치 없음"],
  );
});

test("결과 분류: 이름이 점 두 개로 시작하는 폴더(..odd)도 시험 폴더 안의 것으로 본다. 정말 밖에 있는 파일만 전체 경로로 적는다", () => {
  const inside = path.join(ROOT, "..odd", "a.test.js");
  const outside = path.join(path.dirname(ROOT), "check-tests-other-root", "b.test.js");
  const r = classify([ev("pass", inside, "안에 있는 시험", { kind: "test" }), ev("pass", outside, "밖에 있는 시험", { kind: "test" })], ROOT);
  assert.deepEqual(
    r.tests.map((t) => t.id),
    ["..odd/a.test.js › 안에 있는 시험", `${outside.split(path.sep).join("/")} › 밖에 있는 시험`],
  );
});

test("결과 분류: Node.js가 낸 합계 줄을 읽는다 (여러 번 나오면 마지막 것이 전체 합계)", () => {
  const diag = (message) => ({ e: "diag", message });
  const r = classify(
    [diag("tests 3"), diag("tests 200"), diag("suites 0"), diag("pass 176"), diag("fail 0"), diag("cancelled 0"), diag("skipped 24"), diag("todo 0"), diag("duration_ms 12.5"), diag("tests 5 more")],
    ROOT,
  );
  assert.deepEqual(r.node, { tests: 200, pass: 176, fail: 0, cancelled: 0, skipped: 24, todo: 0 });
  assert.equal(classify([], ROOT).node, null, "합계 줄이 없으면 null");
});

test("결과 분류: 통째로 건너뛰거나 '할 일'로 표시한 묶음(describe)을 따로 모은다 (그 안의 시험은 보고되지 않는다)", () => {
  const f = F("s.test.js");
  const r = classify(
    [
      ev("pass", f, "사유 없이 건너뛴 묶음", { kind: "suite", skip: true }),
      ev("pass", f, "사유를 적고 건너뛴 묶음", { kind: "suite", skip: "사유 글자" }),
      ev("pass", f, "할 일 묶음", { kind: "suite", todo: true }),
      ev("pass", f, "보통 묶음", { kind: "suite" }),
    ],
    ROOT,
  );
  assert.deepEqual(
    r.suites.map((s) => s.id),
    ["test/s.test.js › 사유 없이 건너뛴 묶음", "test/s.test.js › 사유를 적고 건너뛴 묶음", "test/s.test.js › 할 일 묶음"],
  );
  assert.equal(r.counts.tests, 0, "묶음은 시험으로 세지 않는다");
});

test("결과 분류: '실패 예상(expectFailure)' 표시가 붙은 시험을 표시해 둔다 (실패해도 통과로 보고되기 때문)", () => {
  const f = F("x.test.js");
  const r = classify([ev("pass", f, "실패가 가려진 시험", { kind: "test", expectFailure: true }), ev("pass", f, "보통 시험", { kind: "test" })], ROOT);
  assert.deepEqual(
    r.tests.map((t) => [t.id, t.status, Boolean(t.expectFailure)]),
    [
      ["test/x.test.js › 실패가 가려진 시험", "pass", true],
      ["test/x.test.js › 보통 시험", "pass", false],
    ],
  );
});

test("결과 분류: 파일 자체가 시험 하나로 보고되면(시험이 없는 파일, 읽다가 끝난 파일) 운영체제와 상관없는 이름표를 붙인다", () => {
  const helper = F("helpers", "util.js");
  const r = classify(
    [
      // Node.js는 그 파일의 경로를 이름으로 쓴다 (윈도우에서는 \로, 리눅스에서는 /로 이어 붙인 상대 경로)
      ev("pass", helper, path.join("test", "helpers", "util.js"), { kind: "test" }),
      // 버전에 따라 이름이 전체 경로이고 파일 위치는 오지 않는다
      ev("fail", undefined, F("crash.test.js"), { kind: "test" }),
      // 이름이 .js로 끝나도, 다른 파일 안에 있는 보통 시험이면 그대로 둔다
      ev("pass", F("a.test.js"), "foo.js", { kind: "test" }),
      ev("start", F("a.test.js"), "부모"),
      ev("pass", F("a.test.js"), "bar.js", { kind: "test", nesting: 1 }),
    ],
    ROOT,
  );
  assert.deepEqual(
    r.tests.map((t) => [t.id, t.status, Boolean(t.fileEntry)]),
    [
      ["test/helpers/util.js › (파일 전체)", "pass", true],
      ["test/crash.test.js › (파일 전체)", "fail", true],
      ["test/a.test.js › foo.js", "pass", false],
      ["test/a.test.js › 부모 › bar.js", "pass", false],
    ],
  );
  assert.equal(r.tests[0].file, "test/helpers/util.js");
});

// ── 기준선과 비교 ─────────────────────────────────────
// 어디서 돌렸는지: 운영체제, Node.js 버전, 자동 확인(CI)인지, git이 있는지, git으로 받은 폴더인지
const W = (platform, more = {}) => ({ platform, node: "v26.14.0", ci: false, git: true, gitCheckout: true, ...more });
const BASE = () => ({
  base: "abc1234",
  recorded: { date: "2026-12-04", platform: "win32", node: "v26.14.0", tests: 4, pass: 3, fail: 0, skip: 1 },
  tests: ["test/a.test.js › 하나", "test/a.test.js › 둘", "test/a.test.js › 윈도우 전용", "test/a.test.js › 리눅스 전용"],
  added: [{ task: "0-1", tests: ["test/b.test.js › 새 시험"] }],
  reasons: {
    "윈도우에서만": { on: ["linux", "darwin"], why: "윈도우용 스크립트를 돌리는 시험" },
    "리눅스에서만": { on: ["win32", "darwin"], why: "리눅스용 스크립트를 돌리는 시험" },
    "git이 없음": { on: [], when: "git-missing", why: "git이 설치되지 않은 환경" },
  },
  skips: {
    win32: { "리눅스에서만": ["test/a.test.js › 리눅스 전용"] },
    linux: { "윈도우에서만": ["test/a.test.js › 윈도우 전용"] },
    env: { "git이 없음": ["test/a.test.js › 둘"] },
  },
});
const A = "test/a.test.js › ";
const NEW = "test/b.test.js › 새 시험";
const FRESH = "test/c.test.js › 아직 등록 안 한 시험";
// 윈도우에서 문제없이 돈 결과
const WIN = {
  [A + "하나"]: "pass",
  [A + "둘"]: "pass",
  [A + "윈도우 전용"]: "pass",
  [A + "리눅스 전용"]: ["skip", "리눅스에서만"],
  [NEW]: "pass",
};
// 결과 만들기. 값: "pass" 같은 상태 글자, ["skip", 사유], 또는 { status, expectFailure, fileEntry }
function result(statuses) {
  const tests = Object.entries(statuses).map(([id, s]) => ({
    id,
    file: id.split(" › ")[0],
    name: id.split(" › ").at(-1),
    status: Array.isArray(s) ? "skip" : typeof s === "string" ? s : s.status,
    reason: Array.isArray(s) ? s[1] : "",
    ...(typeof s === "object" && !Array.isArray(s) ? s : {}),
  }));
  const n = (k) => tests.filter((t) => t.status === k).length;
  return {
    tests,
    suites: [],
    counts: { tests: tests.length, pass: n("pass"), fail: n("fail"), skip: n("skip"), todo: n("todo") },
    node: { tests: tests.length, pass: n("pass"), fail: n("fail"), cancelled: 0, skipped: n("skip"), todo: n("todo") },
  };
}
const problemsOf = (statuses, where = W("win32"), baseline = BASE()) => compare(result(statuses), baseline, where);

test("비교: 기준선대로 돌았으면 문제가 없다", () => {
  const p = problemsOf(WIN);
  assert.equal(countProblems(p), 0, JSON.stringify(p));
  assert.deepEqual(p.envSkipped, []);
});

test("비교: 등록된 시험이 사라지면 걸린다 (기준선 185개와 그 뒤 더한 시험 모두)", () => {
  const { [A + "둘"]: gone, ...rest } = WIN;
  assert.deepEqual(problemsOf(rest).missing, [A + "둘"]);
  const { [NEW]: gone2, ...rest2 } = WIN;
  assert.deepEqual(problemsOf(rest2).missing, [NEW]);
  assert.equal(countProblems(problemsOf(rest)), 1);
});

test("비교: 실패한 시험, '할 일(todo)' 표시, '실패 예상(expectFailure)' 표시가 붙은 시험은 걸린다", () => {
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: "fail" }).failed, [A + "하나"]);
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: "todo" }).todo, [A + "하나"]);
  const hidden = problemsOf({ ...WIN, [A + "하나"]: { status: "pass", expectFailure: true } });
  assert.deepEqual(hidden.expectFailure, [A + "하나"]);
  assert.equal(countProblems(hidden), 1);
});

test("비교: 사유 없는 건너뜀, 목록에 없는 사유, 이 운영체제에 맞지 않는 사유는 걸린다", () => {
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: ["skip", ""] }).noReason, [A + "하나"]);
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: ["skip", "귀찮아서"] }).unknownReason, [{ id: A + "하나", reason: "귀찮아서" }]);
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: ["skip", "윈도우에서만"] }).wrongPlatform, [{ id: A + "하나", reason: "윈도우에서만" }]);
  // 아직 등록하지 않은 새 시험도 사유는 맞아야 한다
  assert.deepEqual(problemsOf({ ...WIN, [FRESH]: ["skip", "윈도우에서만"] }).wrongPlatform, [{ id: FRESH, reason: "윈도우에서만" }]);
  assert.deepEqual(problemsOf({ ...WIN, [FRESH]: ["skip", ""] }).noReason, [FRESH]);
});

test("비교: 돌던 시험을 건너뜀으로 바꾸면, 사유가 그럴듯해도 걸린다 (기준선 시험도, 그 뒤 더한 시험도)", () => {
  // '리눅스에서만'은 윈도우에서 쓸 수 있는 사유지만, '하나'는 윈도우에서 돌던 시험이다
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: ["skip", "리눅스에서만"] }).newlySkipped, [{ id: A + "하나", reason: "리눅스에서만" }]);
  assert.deepEqual(problemsOf({ ...WIN, [NEW]: ["skip", "리눅스에서만"] }).newlySkipped, [{ id: NEW, reason: "리눅스에서만" }]);
  // 아직 등록하지 않은 새 시험은 사유만 맞으면 된다 (등록할 때 '건너뛴다'고 함께 적힌다)
  const fresh = problemsOf({ ...WIN, [FRESH]: ["skip", "리눅스에서만"] });
  assert.deepEqual(fresh.newlySkipped, []);
  assert.deepEqual(fresh.unregistered, [FRESH]);
  assert.equal(countProblems(fresh), 1);
});

test("비교: 환경 사유(git이 없음 등)는 정말 그런 환경이고, 그 사유로 건너뛸 수 있다고 적힌 시험일 때만 통한다", () => {
  const skipTwo = { ...WIN, [A + "둘"]: ["skip", "git이 없음"] };
  const noGit = problemsOf(skipTwo, W("win32", { git: false }));
  assert.equal(countProblems(noGit), 0, JSON.stringify(noGit));
  assert.deepEqual(noGit.envSkipped, [{ id: A + "둘", reason: "git이 없음" }]);
  // git이 있는데 'git이 없음'으로 건너뛰면 걸린다
  assert.deepEqual(problemsOf(skipTwo, W("win32")).conditionFalse, [{ id: A + "둘", reason: "git이 없음" }]);
  // 자동 확인(CI)에서는 통하지 않는다: 거기서는 git이 늘 있어야 하고, 시험이 모두 돌아야 한다
  assert.deepEqual(problemsOf(skipTwo, W("win32", { git: false, ci: true })).conditionFalse, [{ id: A + "둘", reason: "git이 없음" }]);
  // 그런 환경이 맞아도, 그 사유로 건너뛸 수 있다고 적히지 않은 시험이면 걸린다
  assert.deepEqual(problemsOf({ ...WIN, [A + "하나"]: ["skip", "git이 없음"] }, W("win32", { git: false })).newlySkipped, [{ id: A + "하나", reason: "git이 없음" }]);
  assert.deepEqual(problemsOf({ ...WIN, [NEW]: ["skip", "git이 없음"] }, W("win32", { git: false })).newlySkipped, [{ id: NEW, reason: "git이 없음" }]);
  // 아직 등록하지 않은 새 시험은 그런 환경이기만 하면 된다 (등록할 때 건너뜀 목록에도 함께 적힌다)
  const fresh = problemsOf({ ...WIN, [FRESH]: ["skip", "git이 없음"] }, W("win32", { git: false }));
  assert.deepEqual(fresh.newlySkipped, []);
  assert.deepEqual(fresh.envSkipped, [{ id: FRESH, reason: "git이 없음" }]);
  assert.equal(countProblems(fresh), 1, "등록되지 않았다는 것 하나만");
});

test("비교: 환경 조건 — 윈도우의 Node.js 25.5 미만, git으로 받지 않은 폴더, 자동 확인이 아닌 곳", () => {
  const b = BASE();
  b.reasons["가짜 없음"] = { on: [], when: "windows-node-below-25.5", why: "가짜 Claude를 묶을 수 없는 환경" };
  b.reasons["저장소 아님"] = { on: [], when: "not-a-git-checkout", why: "압축 파일로 받은 폴더" };
  b.reasons["개인 PC"] = { on: [], when: "not-ci", why: "자동 확인에서만 도는 시험" };
  b.skips.env = { "가짜 없음": [A + "하나"], "저장소 아님": [A + "하나"], "개인 PC": [A + "하나"] };
  // '하나'를 그 사유로 건너뛰었을 때 받아들여지는가 (그런 환경이 아니면 conditionFalse로 걸린다)
  const ok = (reason, where) => {
    const p = compare(result({ ...WIN, [A + "하나"]: ["skip", reason] }), b, where);
    const refused = p.conditionFalse.some((e) => e.id === A + "하나");
    assert.equal(p.envSkipped.some((e) => e.id === A + "하나"), !refused, "받아들이거나 걸리거나 둘 중 하나");
    return !refused;
  };
  assert.equal(ok("가짜 없음", W("win32", { node: "v20.20.2", ci: true })), true, "자동 확인의 윈도우 · Node.js 20에서도 통한다");
  assert.equal(ok("가짜 없음", W("win32", { node: "v25.4.0" })), true);
  assert.equal(ok("가짜 없음", W("win32", { node: "v25.5.0" })), false);
  assert.equal(ok("가짜 없음", W("win32", { node: "v26.14.0" })), false);
  assert.equal(ok("가짜 없음", W("linux", { node: "v20.20.2" })), false, "윈도우가 아니면 통하지 않는다");
  assert.equal(ok("가짜 없음", W("win32", { node: "이상한 값" })), false, "버전을 읽을 수 없으면 통하지 않는다");
  assert.equal(ok("저장소 아님", W("win32", { gitCheckout: false })), true);
  assert.equal(ok("저장소 아님", W("win32", { git: false })), true, "git이 없어도 그 시험들은 같은 사유로 건너뛴다");
  assert.equal(ok("저장소 아님", W("win32")), false);
  assert.equal(ok("저장소 아님", W("win32", { gitCheckout: false, ci: true })), false);
  assert.equal(ok("개인 PC", W("win32")), true);
  assert.equal(ok("개인 PC", W("win32", { ci: true })), false);
});

test("비교: 건너뛴다고 적힌 시험이 실제로는 돌면 걸린다 (기록이 사실과 같아야 한다)", () => {
  assert.deepEqual(problemsOf({ ...WIN, [A + "리눅스 전용"]: "pass" }).unexpectedRun, [A + "리눅스 전용"]);
});

test("비교: 건너뜀 목록이 없거나 망가져 있으면, 등록된 시험의 건너뜀은 모두 걸린다 (목록을 지워서 느슨하게 만들 수 없다)", () => {
  // 목록이 아직 없는 운영체제 (macOS)
  const mac = { ...WIN, [A + "윈도우 전용"]: ["skip", "윈도우에서만"] };
  assert.deepEqual(
    problemsOf(mac, W("darwin")).newlySkipped.map((e) => e.id),
    [A + "윈도우 전용", A + "리눅스 전용"],
  );
  // 윈도우의 목록을 지우거나, 목록 자리에 다른 것을 넣어도 마찬가지
  const expected = [{ id: A + "리눅스 전용", reason: "리눅스에서만" }];
  for (const broken of ["(지움)", null, A + "리눅스 전용", { "리눅스에서만": A + "리눅스 전용" }, { "리눅스에서만": null }, []]) {
    const b = BASE();
    if (broken === "(지움)") delete b.skips.win32;
    else b.skips.win32 = broken;
    assert.deepEqual(compare(result(WIN), b, W("win32")).newlySkipped, expected, JSON.stringify(broken));
  }
  const none = BASE();
  delete none.skips;
  assert.deepEqual(compare(result(WIN), none, W("win32")).newlySkipped, expected);
});

test("비교: 등록하지 않은 새 시험은 걸린다 (등록해 두어야 나중에 사라져도 알 수 있다)", () => {
  assert.deepEqual(problemsOf({ ...WIN, [FRESH]: "pass" }).unregistered, [FRESH]);
});

test("비교: 통째로 건너뛴 묶음(describe)과, 시험이 하나도 없는 시험 파일은 걸린다", () => {
  const r = result(WIN);
  r.suites = [{ id: "test/a.test.js › 숨긴 묶음", skip: true, todo: false }];
  const hidden = compare(r, BASE(), W("win32"));
  assert.deepEqual(hidden.suiteSkipped, ["test/a.test.js › 숨긴 묶음"]);
  assert.equal(countProblems(hidden), 1);

  const empty = problemsOf({ ...WIN, "test/helpers/util.js › (파일 전체)": { status: "pass", fileEntry: true } });
  assert.deepEqual(empty.emptyFile, ["test/helpers/util.js"]);
  assert.deepEqual(empty.unregistered, [], "등록할 수 있는 시험으로 보지 않는다");
  assert.equal(countProblems(empty), 1);

  const crashed = problemsOf({ ...WIN, "test/x.test.js › (파일 전체)": { status: "fail", fileEntry: true } });
  assert.deepEqual(crashed.failed, ["test/x.test.js › (파일 전체)"]);
  assert.deepEqual(crashed.unregistered, []);
});

test("비교: 센 숫자가 Node.js의 합계와 다르거나, 합계를 읽지 못했으면 걸린다", () => {
  const off = result(WIN);
  off.node.pass += 1;
  assert.equal(compare(off, BASE(), W("win32")).countMismatch.length, 1);
  const none = result(WIN);
  none.node = null;
  assert.equal(compare(none, BASE(), W("win32")).countMismatch.length, 1);
  // 시간 초과로 끊긴 시험을 Node.js는 '취소'로 따로 센다 — 이 도구는 실패로 센다
  const cancelled = result({ ...WIN, [A + "하나"]: "fail" });
  cancelled.node.fail = 0;
  cancelled.node.cancelled = 1;
  assert.deepEqual(compare(cancelled, BASE(), W("win32")).countMismatch, []);
});

// ── 기준선 파일은 덧붙이기만 ──────────────────────────
test("기준선 파일: 새 시험·새 사유·새 운영체제를 덧붙이는 것과 더 엄격해지는 변경은 괜찮다", () => {
  const prev = BASE();
  assert.deepEqual(checkAppendOnly(prev, BASE()), []);
  const next = BASE();
  next.added.push({ task: "0-2", tests: ["test/c.test.js › 또 새 시험"] });
  next.reasons["새 사유"] = { on: ["win32"], why: "새로 생긴 사유" };
  next.skips.win32["새 사유"] = ["test/c.test.js › 또 새 시험"]; // 이번에 등록하는 시험은 '건너뛴다'고 적을 수 있다
  next.skips.darwin = { "윈도우에서만": [A + "윈도우 전용"] }; // 처음 돌려 본 운영체제
  next.skips.win32["리눅스에서만"] = []; // 건너뛰던 시험이 이제 돈다
  next.skips.linux = {}; // 목록을 비우면 그 운영체제에서는 건너뜀이 모두 걸린다 (더 엄격)
  delete next.reasons["git이 없음"].when; // 환경 조건을 떼면 그 사유는 어디서도 통하지 않는다 (더 엄격)
  next.skips.env = {};
  assert.deepEqual(checkAppendOnly(prev, next), []);
});

test("기준선 파일: 시험을 빼거나, 기록한 숫자를 고치거나, 건너뛰어도 되는 범위를 넓히면 걸린다", () => {
  const prev = BASE();
  const bad = (change) => {
    const next = BASE();
    change(next);
    return checkAppendOnly(prev, next);
  };
  assert.equal(bad((b) => b.tests.pop()).length, 1, "기준선 시험을 뺌");
  assert.equal(bad((b) => (b.tests[0] = A + "이름 바꿈")).length, 1, "기준선 시험의 이름을 바꿈");
  assert.equal(bad((b) => (b.recorded.pass = 4)).length, 1, "기록한 숫자를 고침");
  assert.equal(bad((b) => (b.base = "zzz9999")).length, 1, "기준 지점을 고침");
  assert.equal(bad((b) => (b.added = [])).length, 1, "더한 시험을 뺌");
  assert.equal(bad((b) => b.skips.win32["리눅스에서만"].push(A + "하나")).length, 1, "돌던 시험을 건너뛰어도 되는 목록에 넣음");
  assert.equal(bad((b) => b.skips.win32["리눅스에서만"].push(NEW)).length, 1, "그 뒤 더한 시험도 마찬가지");
  assert.equal(bad((b) => (b.skips.win32["새 사유"] = [A + "하나"])).length, 1, "다른 사유로 넣어도 마찬가지");
  assert.equal(bad((b) => b.skips.env["git이 없음"].push(A + "하나")).length, 1, "환경 사유 목록에 넣음");
  // 목록을 통째로 지웠다가 나중에 '새 목록'으로 다시 넣는 길을 막는다: 비울 수는 있어도 지울 수는 없다
  assert.equal(bad((b) => delete b.skips.linux).length, 1, "건너뜀 목록을 통째로 지움");
  assert.equal(bad((b) => (b.skips.env = "x")).length, 1, "건너뜀 목록 자리에 다른 것을 넣음");
  assert.equal(bad((b) => delete b.skips).length, 3, "건너뜀 목록 전체를 지움 (목록 셋이 모두 없어짐)");
  assert.equal(bad((b) => b.reasons["윈도우에서만"].on.push("win32")).length, 1, "사유가 통하는 운영체제를 넓힘");
  assert.equal(bad((b) => (b.reasons["윈도우에서만"].when = "not-ci")).length, 1, "사유에 환경 조건을 붙여 다른 곳에서도 통하게 함");
  assert.equal(bad((b) => (b.reasons["git이 없음"].when = "not-ci")).length, 1, "환경 조건을 다른 것으로 바꿈");
});

// 환경 사유(skips.env)는 사유마다 통하는 환경이 다르다. 예: '가짜 Claude를 만들 수 없음'은 자동 확인의 윈도우 · Node 20에서도 통한다.
// 그래서 전부터 있던 시험을 '다른 환경 사유' 아래에 적는 것도, 건너뛰어도 되는 범위를 넓히는 변경이다.
test("기준선 파일: 전부터 있던 시험을 다른 환경 사유 아래에 옮겨 적으면 걸린다 (사유마다 통하는 환경이 다르다)", () => {
  const FAKE = "가짜 Claude를 만들 수 없음";
  const prev = BASE();
  prev.reasons[FAKE] = { on: [], when: "windows-node-below-25.5", why: "가짜 Claude를 실행 파일로 묶을 수 없는 환경" };
  prev.skips.env[FAKE] = [A + "하나"];
  assert.deepEqual(validateBaseline(prev), []);
  const change = (edit) => {
    const next = structuredClone(prev);
    edit(next);
    assert.deepEqual(validateBaseline(next), [], "모양은 멀쩡한 변경이다 (모양 확인으로는 잡히지 않는다)");
    return checkAppendOnly(prev, next);
  };
  // 'git이 없음' 아래에 있던 시험 '둘'을 '가짜 Claude…' 아래에 적는다
  assert.equal(change((b) => b.skips.env[FAKE].push(A + "둘")).length, 1, "다른 환경 사유 아래에 베껴 적음");
  const moved = change((b) => {
    b.skips.env[FAKE].push(A + "둘");
    b.skips.env["git이 없음"] = [];
  });
  assert.equal(moved.length, 1, "다른 환경 사유 아래로 옮겨 적음");
  assert.ok(moved[0].includes(FAKE) && moved[0].includes(A + "둘"), moved[0]);
  // 새로 만든 환경 사유 아래에 적어도 마찬가지다
  const fresh = change((b) => {
    b.reasons["지금은 건너뜀"] = { on: [], when: "not-ci", why: "새로 더한 사유 (자동 확인이 아닌 곳이면 어디서나 통한다)" };
    b.skips.env["지금은 건너뜀"] = [A + "둘"];
  });
  assert.equal(fresh.length, 1, "새 환경 사유 아래로 옮겨 적음");
  // 환경 사유 목록이 없던 기준선에 목록을 새로 만들면서 전부터 있던 시험을 넣는 것도 같다
  const noEnv = BASE();
  delete noEnv.skips.env;
  const firstEnv = structuredClone(noEnv);
  firstEnv.skips.env = { "git이 없음": [A + "하나"] };
  assert.equal(checkAppendOnly(noEnv, firstEnv).length, 1, "환경 사유 목록을 새로 만들면서 전부터 있던 시험을 넣음");
  // 괜찮은 것: 그대로 두기, 목록에서 빼기, 이번에 등록하는 새 시험을 적기
  assert.deepEqual(
    change(() => {}),
    [],
  );
  assert.deepEqual(
    change((b) => {
      b.added.push({ task: "0-2", tests: ["test/c.test.js › 또 새 시험"] });
      b.skips.env[FAKE].push("test/c.test.js › 또 새 시험");
      b.skips.env["git이 없음"] = [];
    }),
    [],
  );
});

// 사유의 on(통하는 운영체제)에서 하나를 빼는 것은 보통 더 엄격해지는 변경이다. 하지만 환경 조건(when)이 있는 사유는 다르다:
// 뺀 운영체제에서는 그 사유가 '환경 사유'로 통하게 되어, skips.env에 적힌 시험을 그 운영체제에서 건너뛸 수 있게 된다.
test("기준선 파일: 환경 조건이 있는 사유에서 운영체제를 빼면 걸린다 (그 운영체제에서 환경 사유로 통하게 된다)", () => {
  const CI_ONLY = "확인용 서버의 리눅스에서만";
  const prev = BASE();
  prev.reasons[CI_ONLY] = { on: ["win32", "darwin"], when: "not-ci", why: "자동 확인의 리눅스에서만 도는 시험" };
  prev.skips.win32[CI_ONLY] = [A + "하나"];
  prev.skips.env[CI_ONLY] = [A + "하나"];
  assert.deepEqual(validateBaseline(prev), []);
  const next = structuredClone(prev);
  next.reasons[CI_ONLY].on = ["win32"]; // darwin을 뺐다
  assert.deepEqual(validateBaseline(next), []);
  // 무엇이 달라지는가: macOS의 개인 PC에서 '하나'를 이 사유로 건너뛰면, 전에는 걸렸고 이제는 통한다
  const run = { [A + "하나"]: ["skip", CI_ONLY], [A + "둘"]: "pass", [A + "윈도우 전용"]: "pass", [A + "리눅스 전용"]: "pass", [NEW]: "pass" };
  assert.deepEqual(problemsOf(run, W("darwin"), prev).newlySkipped, [{ id: A + "하나", reason: CI_ONLY }], "전에는 macOS에서 걸렸다");
  assert.equal(countProblems(problemsOf(run, W("darwin"), next)), 0, "운영체제를 빼고 나면 macOS의 개인 PC에서 통한다");
  // 그러니 이 변경은 '덧붙이기만'이 아니다
  const found = checkAppendOnly(prev, next);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.ok(found[0].includes(CI_ONLY) && found[0].includes("darwin"), found[0]);
  // 환경 조건이 없는 사유에서 운영체제를 빼는 것은 더 엄격해질 뿐이다 (그 운영체제에서는 그 사유가 아예 통하지 않는다)
  const stricter = structuredClone(prev);
  stricter.reasons["윈도우에서만"].on = ["linux"];
  assert.deepEqual(checkAppendOnly(prev, stricter), []);
  // 운영체제를 빼면서 환경 조건도 함께 떼는 것도 그렇다
  const both = structuredClone(prev);
  both.reasons[CI_ONLY].on = ["win32"];
  delete both.reasons[CI_ONLY].when;
  assert.deepEqual(checkAppendOnly(prev, both), []);
});

test("새 시험 등록: added에 덧붙이고, 건너뛴 새 시험은 건너뜀 목록에도 적는다. 나머지는 그대로 둔다", () => {
  const b = BASE();
  const fresh = [
    { id: "test/c.test.js › 새로 더함", status: "pass", reason: "" },
    { id: "test/c.test.js › 윈도우에서 못 돎", status: "skip", reason: "리눅스에서만" },
    { id: "test/c.test.js › git이 있어야 돎", status: "skip", reason: "git이 없음" },
  ];
  const next = addNew(b, fresh, "0-2", "win32");
  assert.deepEqual(next.added, [
    { task: "0-1", tests: [NEW] },
    { task: "0-2", tests: fresh.map((t) => t.id) },
  ]);
  assert.deepEqual(next.skips.win32["리눅스에서만"], [A + "리눅스 전용", "test/c.test.js › 윈도우에서 못 돎"], "이 운영체제에서 통하는 사유 → 이 운영체제의 목록");
  assert.deepEqual(next.skips.env["git이 없음"], [A + "둘", "test/c.test.js › git이 있어야 돎"], "환경 사유 → 환경 목록");
  assert.deepEqual({ ...next, added: b.added, skips: { ...next.skips, win32: b.skips.win32, env: b.skips.env } }, b, "다른 항목은 그대로");
  assert.deepEqual(b, BASE(), "받은 것을 고치지 않는다");
  assert.deepEqual(checkAppendOnly(b, next), [], "등록은 덧붙이기다");
  assert.deepEqual(validateBaseline(next), []);
  // 같은 작업 이름으로 한 번 더 등록하면 그 묶음 뒤에 붙인다
  const again = addNew(next, [{ id: "test/c.test.js › 넷째", status: "pass", reason: "" }], "0-2", "win32");
  assert.equal(again.added.length, 2);
  assert.equal(again.added.at(-1).tests.at(-1), "test/c.test.js › 넷째");
});

test("기준선 파일의 모양: 목록이 망가져 있으면 알려 준다 (망가진 목록 때문에 확인이 느슨해지지 않게)", () => {
  assert.deepEqual(validateBaseline(BASE()), []);
  const lean = BASE();
  delete lean.added;
  delete lean.skips;
  delete lean.recorded;
  assert.deepEqual(validateBaseline(lean), [], "added · skips · recorded는 없어도 된다");
  // 고친 곳마다, 그 어긋남을 짚는 말이 나와야 한다
  const bad = (change, expected) => {
    const b = BASE();
    change(b);
    const found = validateBaseline(b);
    assert.ok(
      found.some((line) => line.includes(expected)),
      `"${expected}"가 나와야 하는데: ${JSON.stringify(found)}`,
    );
  };
  bad((b) => delete b.tests, "tests(기준선 시험 목록)가 없거나");
  bad((b) => (b.tests = "하나"), "tests(기준선 시험 목록)가 없거나");
  bad((b) => b.tests.push(b.tests[0]), "tests: 같은 시험이 두 번");
  bad((b) => b.tests.push(7), "tests: 시험 이름이 글자가 아닌");
  bad((b) => b.added[0].tests.push(b.tests[0]), "added(0-1): 같은 시험이 두 번");
  bad((b) => (b.added = {}), "added: 목록([ … ])이 아닙니다");
  bad((b) => (b.added[0] = "x"), "added의 1번째");
  bad((b) => delete b.added[0].task, "added의 1번째");
  bad((b) => (b.added[0].tests = "x"), "added(0-1): 시험 이름 목록([ … ])이 아닙니다");
  bad((b) => (b.reasons = []), "reasons: { 사유");
  bad((b) => (b.reasons["윈도우에서만"] = "x"), 'reasons의 "윈도우에서만": on');
  bad((b) => delete b.reasons["윈도우에서만"].on, 'reasons의 "윈도우에서만": on');
  bad((b) => (b.reasons["윈도우에서만"].on = ["linux", 7]), 'reasons의 "윈도우에서만": on');
  bad((b) => (b.reasons["윈도우에서만"].why = ""), 'reasons의 "윈도우에서만": 왜 괜찮은지');
  bad((b) => (b.reasons["git이 없음"].when = "no-such-condition"), "when에 적힌 환경 조건을 모릅니다");
  bad((b) => (b.skips = []), "skips: { 운영체제");
  bad((b) => (b.skips.win32 = null), "skips.win32: { 사유");
  bad((b) => (b.skips.win32 = "x"), "skips.win32: { 사유");
  bad((b) => (b.skips.win32["리눅스에서만"] = A + "리눅스 전용"), 'skips.win32의 "리눅스에서만": 시험 이름 목록');
  bad((b) => (b.skips.win32["없는 사유"] = []), 'skips.win32의 "없는 사유": 사유 목록(reasons)에 없는');
  bad((b) => b.skips.win32["리눅스에서만"].push("test/z.test.js › 등록 안 된 시험"), "등록되지 않은 시험입니다 — test/z.test.js › 등록 안 된 시험");
  bad((b) => (b.skips.win32["윈도우에서만"] = [A + "하나"]), "이 운영체제에서 통하지 않는 사유");
  bad((b) => (b.skips.env["윈도우에서만"] = [A + "하나"]), "환경 조건(when)이 없는 사유는 skips.env에");
  assert.deepEqual(validateBaseline(null), ["파일의 내용이 { … } 모양이 아닙니다."]);
  assert.equal(validateBaseline([]).length, 1);
  // 기준선 파일이 아닌 파일이면 다른 내용은 들여다보지 않는다 (엉뚱한 파일을 가리켰을 때 그 내용을 화면에 내지 않게)
  assert.deepEqual(validateBaseline({ reasons: { secret: "x" }, skips: { secret: "x" }, added: "secret" }), ["tests(기준선 시험 목록)가 없거나 목록([ … ])이 아닙니다."]);
});

test("git 찾기: PATH에 적힌 절대 경로의 폴더에서만 찾는다 (시험하는 폴더 안의 git을 실행하지 않게)", () => {
  const win = new Set(["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\repo\\git.exe", "C:\\tools\\git"]);
  const onWin = { platform: "win32", isFile: (f) => win.has(f) };
  assert.equal(findOnPath("git", '.;;C:\\Windows;"C:\\Program Files\\Git\\cmd";C:\\repo', onWin), "C:\\Program Files\\Git\\cmd\\git.exe", "따옴표로 싼 항목도 읽고, 앞에 적힌 폴더가 먼저");
  assert.equal(findOnPath("git", ".;bin;;", { platform: "win32", isFile: () => true }), null, "지금 폴더(.) · 상대 경로 · 빈 항목에서는 찾지 않는다");
  assert.equal(findOnPath("git", "C:\\tools", onWin), null, "윈도우에서는 .exe만 찾는다");
  assert.equal(findOnPath("git", "C:\\Windows", onWin), null);
  const nix = new Set(["/usr/bin/git"]);
  const onLinux = { platform: "linux", isFile: (f) => nix.has(f) };
  assert.equal(findOnPath("git", ":.:bin:/usr/local/bin:/usr/bin", onLinux), "/usr/bin/git");
  assert.equal(findOnPath("git", ":.:", { platform: "linux", isFile: () => true }), null);
  assert.equal(findOnPath("git", undefined, onLinux), null);
});

test("git 실행 환경: 저장소의 위치를 가리키는 GIT_* 변수는 빼고 넘긴다 (git 훅 안에서 돌려도 다른 저장소를 읽고 쓰지 않게)", () => {
  const env = {
    PATH: "/usr/bin",
    HOME: "/home/me",
    GIT_DIR: "/other/.git",
    GIT_WORK_TREE: "/other",
    GIT_INDEX_FILE: "/other/.git/index.lock",
    GIT_OBJECT_DIRECTORY: "/other/.git/objects",
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "/elsewhere/objects",
    GIT_COMMON_DIR: "/other/.git",
    GIT_PREFIX: "sub/",
    GIT_EDITOR: "vi",
    GIT_SSH_COMMAND: "ssh -i key",
    GIT_CONFIG_GLOBAL: "/home/me/.gitconfig",
    GIT_CONFIG_PARAMETERS: "'user.name=someone'",
  };
  const kept = { PATH: "/usr/bin", HOME: "/home/me", GIT_EDITOR: "vi", GIT_SSH_COMMAND: "ssh -i key", GIT_CONFIG_GLOBAL: "/home/me/.gitconfig", GIT_CONFIG_PARAMETERS: "'user.name=someone'" };
  assert.deepEqual(withoutGitLocation(env, "linux"), kept, "위치를 가리키는 것만 뺀다 (편집기 · 접속 · 설정을 전하는 변수는 남긴다)");
  assert.equal(env.GIT_DIR, "/other/.git", "받은 것은 고치지 않는다");
  // 윈도우는 환경변수 이름의 대소문자를 가리지 않는다. 다른 곳에서는 대소문자가 다르면 다른 변수다
  assert.deepEqual(withoutGitLocation({ Path: "C:\\x", git_dir: "C:\\other\\.git", Git_Index_File: "C:\\other\\.git\\index" }, "win32"), { Path: "C:\\x" });
  assert.deepEqual(withoutGitLocation({ git_dir: "이름이 다른 변수" }, "linux"), { git_dir: "이름이 다른 변수" });
});

// ── 결과표 ────────────────────────────────────────────
test("결과표: 기준선 숫자 한 줄, 건너뛴 시험을 사유별로 전부, 문제 목록을 보여 준다", () => {
  const b = BASE();
  const show = (statuses, where = W("win32")) => {
    const r = result(statuses);
    return formatReport({ result: r, baseline: b, problems: compare(r, b, where), platform: where.platform, node: where.node });
  };
  const good = show(WIN);
  assert.ok(good.includes("win32 · Node.js v26.14.0"), good);
  assert.ok(good.includes("기준선 4개 모두 있음 · 통과 3 · 실패 0 · 건너뜀 1 · 사유 없는 건너뜀 0"), good);
  assert.ok(good.includes("리눅스에서만 — 1개"), good);
  assert.ok(good.includes("리눅스용 스크립트를 돌리는 시험"), "사유마다 왜 괜찮은지도 보여 준다");
  assert.ok(good.includes(A + "리눅스 전용"), good);
  assert.ok(good.includes("문제 없음"), good);

  const { [A + "둘"]: gone, ...rest } = WIN;
  const bad = show({ ...rest, [A + "하나"]: ["skip", ""] });
  assert.ok(bad.includes("기준선 4개 가운데 1개 없음 · 통과 1 · 실패 0 · 건너뜀 2 · 사유 없는 건너뜀 1"), bad);
  assert.ok(bad.includes(`없어짐: ${A}둘`), bad);
  assert.ok(bad.includes(`사유 없이 건너뜀: ${A}하나`), bad);
  assert.ok(bad.includes("문제 2건"), bad);
  assert.equal(bad.includes("문제 없음"), false);

  // 건너뜀 목록이 없는 운영체제에서는 무엇을 해야 하는지 알려 준다
  const mac = show({ ...WIN, [A + "윈도우 전용"]: ["skip", "윈도우에서만"] }, W("darwin"));
  assert.ok(mac.includes(`돌던 시험이 건너뛰어짐: ${A}윈도우 전용 (사유: 윈도우에서만)`), mac);
  assert.ok(mac.includes("skips.darwin"), mac);
});

test("결과표: 어떤 종류의 문제든 한 줄씩 나온다 (세기만 하고 보여 주지 않는 문제가 없게)", () => {
  const r = result(WIN);
  const problems = compare(r, BASE(), W("win32"));
  const kinds = Object.keys(problems).filter((kind) => kind !== "envSkipped");
  const withReason = ["unknownReason", "wrongPlatform", "conditionFalse", "newlySkipped"];
  kinds.forEach((kind, i) => problems[kind].push(withReason.includes(kind) ? { id: `표시-${i}-`, reason: "사유" } : `표시-${i}-`));
  const text = formatReport({ result: r, baseline: BASE(), problems, baseProblems: ["표시-기준선-"], platform: "win32", node: "v26.14.0" });
  kinds.forEach((kind, i) => assert.ok(text.includes(`표시-${i}-`), `${kind} 종류의 문제가 결과표에 나오지 않음\n${text}`));
  assert.ok(text.includes("표시-기준선-"), text);
  assert.ok(text.includes(`문제 ${kinds.length + 1}건`), text);
  assert.equal(countProblems(problems), kinds.length);
});

// ── 이 저장소의 기준선 파일 ───────────────────────────
test("기준선 파일: 6576fda의 185개와 그날의 숫자(통과 176 · 실패 0 · 건너뜀 24)가 건너뛴 사유와 함께 그대로 적혀 있다", () => {
  const b = JSON.parse(fs.readFileSync(path.join(repo, "test", "baseline.json"), "utf8"));
  assert.deepEqual(validateBaseline(b), []);
  assert.equal(b.base, "6576fda");
  const { skipped, ...numbers } = b.recorded;
  assert.deepEqual(numbers, { date: "2026-12-04", platform: "win32", node: "v26.14.0", tests: 200, pass: 176, fail: 0, skip: 24 });
  // 2027-01-02: TOTP 인증 코드 제거로 이름이 죽은 시험 15개를 기준선에서 빼 200개에서 185개로 갱신하고 지문도 다시 못 박았다.
  assert.equal(b.tests.length, 185);
  assert.equal(new Set(b.tests).size, 185, "같은 이름이 두 번 적혀 있지 않다");
  // 185개의 이름 목록 자체를 지문(SHA-256)으로 못 박는다: 개수는 그대로 두고 이름만 바꿔 넣어도 드러난다.
  // 이전 기준선 파일과 비교하지 못하는 실행(받아 둔 origin/main이 없는 폴더 등)에서도 이 시험이 잡는다.
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify(b.tests)).digest("hex");
  assert.equal(fingerprint, "a2d044b5232a4c5647ac30e96b18294c36ace65fc32a03c7a146ece77739add1", "기준선 시험 185개의 이름 목록이 바뀌었다 (이 목록은 고정이다)");

  // 그날 건너뛴 24개가 사유별로 적혀 있다 (지난 일의 기록이라 고치지 않는다)
  assert.deepEqual(Object.fromEntries(Object.entries(skipped).map(([reason, ids]) => [reason, ids.length])), {
    "윈도우는 실행 권한 구분이 없음": 1,
    "리눅스·macOS에서만 (윈도우는 심볼릭 링크를 만들려면 관리자 권한이 필요)": 2,
    "리눅스·macOS에서만 (bash와 pgrep 필요)": 12,
    "리눅스·macOS에서만 (bash, pgrep, git 필요)": 6,
    "확인용 서버(CI)의 리눅스에서, systemd 사용자 서비스를 쓸 수 있을 때만": 1,
    "리눅스·macOS에서만 (윈도우는 chmod식 파일 권한 구분이 없음)": 1,
    "리눅스에서만 확인": 1,
  });
  const skippedIds = Object.values(skipped).flat();
  assert.equal(new Set(skippedIds).size, 24);
  for (const id of skippedIds) assert.ok(b.tests.includes(id), `기준선에 없는 시험 — ${id}`);
  for (const reason of Object.keys(skipped)) assert.ok(b.reasons[reason], `사유 목록에 없는 사유 — ${reason}`);

  // 지금의 건너뜀 목록(skips)에서 기준선 시험은 줄어들 수만 있다:
  // 윈도우는 그날 건너뛴 24개, 리눅스는 윈도우용 스크립트 시험 18개, 환경 사유는 아래 개수를 넘지 못한다.
  const frozen = new Set(b.tests);
  const baselineIn = (ids) => ids.filter((id) => frozen.has(id));
  for (const id of baselineIn(Object.values(b.skips.win32 ?? {}).flat())) assert.ok(skippedIds.includes(id), `윈도우에서 건너뛰어도 된다고 새로 적힌 기준선 시험 — ${id}`);
  const linux = baselineIn(Object.values(b.skips.linux ?? {}).flat());
  assert.ok(linux.length <= 18, `리눅스에서 건너뛰는 기준선 시험 ${linux.length}개`);
  for (const id of linux) assert.match(id, /^test\/(install-scripts|windows-bot-run)\.test\.js › /);
  const ENV_MAX = {
    "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)": 13,
    "git이 없음": 11,
    "깃 저장소가 아님": 3,
    "확인용 서버(CI)의 리눅스에서, systemd 사용자 서비스를 쓸 수 있을 때만": 1,
  };
  for (const [reason, ids] of Object.entries(b.skips.env ?? {})) {
    const n = baselineIn(ids).length;
    assert.ok(n <= (ENV_MAX[reason] ?? 0), `환경 사유 "${reason}"로 건너뛸 수 있는 기준선 시험 ${n}개`);
  }
  // 사유마다 왜 괜찮은지가 적혀 있다
  for (const [reason, r] of Object.entries(b.reasons)) assert.ok(typeof r.why === "string" && r.why.length >= 10, `왜 괜찮은지가 없음 — ${reason}`);
});

test("기준선 파일: 이 저장소의 기준선에서도, 다른 환경 사유 아래 있던 시험을 '가짜 Claude…' 사유 아래에 적으면 걸린다", () => {
  const prev = JSON.parse(fs.readFileSync(path.join(repo, "test", "baseline.json"), "utf8"));
  const FAKE = "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
  // 이 사유는 자동 확인의 윈도우 · Node 20에서도 통한다. 다른 환경 사유 아래에만 적힌 시험을 이 사유 아래에 베껴 적으면,
  // 그 환경에서 그 시험들을 건너뛰고도 통과할 수 있게 된다.
  const fake = new Set(prev.skips.env[FAKE]);
  const others = [...new Set(Object.values(prev.skips.env).flat())].filter((id) => !fake.has(id));
  assert.ok(others.length > 0, "다른 환경 사유 아래에만 적힌 시험이 있다");
  const next = structuredClone(prev);
  next.skips.env[FAKE].push(...others);
  assert.deepEqual(validateBaseline(next), [], "모양은 멀쩡한 변경이다");
  const found = checkAppendOnly(prev, next);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.ok(found[0].includes(`${others.length}개`) && found[0].includes(FAKE), found[0]);
});

// ── 도구를 실제로 실행 ────────────────────────────────
// 임시 폴더에 작은 시험 묶음을 만들고 도구를 돌린다. 임시 폴더 밖에는 아무것도 쓰지 않고, 끝나면 임시 폴더를 지운다.
const FIXTURE = [
  'const test = require("node:test");',
  'require("node:fs").writeFileSync(require("node:path").join(__dirname, "..", "ran.txt"), "1");',
  'test("하나", () => {});',
  'test("둘", () => {});',
  'test("건너뜀", { skip: "환경 사유" }, () => {});',
  "",
].join("\n");
const fixtureBaseline = (more = []) => ({
  base: "fixture",
  recorded: { date: "2026-01-01", platform: "any", node: "any", tests: 3 + more.length, pass: 2, fail: 0, skip: 1 },
  tests: ["test/a.test.js › 하나", "test/a.test.js › 둘", "test/a.test.js › 건너뜀", ...more.map((n) => `test/a.test.js › ${n}`)],
  added: [],
  reasons: { "환경 사유": { on: [], when: "not-ci", why: "시험용으로 만든 사유 (자동 확인이 아닌 곳에서만 통한다)" } },
  skips: { env: { "환경 사유": ["test/a.test.js › 건너뜀"] } },
});
const made = [];
after(() => {
  for (const dir of made) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 지우지 못해도 시험 결과와는 상관없다 (운영체제가 임시 폴더를 정리한다)
    }
  }
});
function project(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "check-tests-")));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n");
  }
  return dir;
}
function cli(dir, args = [], env = {}) {
  // 바깥(이 시험을 돌리는 쪽)의 설정이 안쪽 실행에 섞이지 않게 한다: 작업 요약 파일, 비교할 기준 지점, 자동 확인 표시,
  // 그리고 git 훅 안에서 물려받는 GIT_DIR 같은 변수 (시험이 일부러 넘기는 값은 아래에서 env로 따로 준다)
  const e = withoutGitLocation(process.env);
  delete e.GITHUB_STEP_SUMMARY;
  delete e.CHECK_TESTS_BASE;
  delete e.CI;
  delete e.FAKE_BIN_DIR;
  const r = spawnSync(process.execPath, [CLI, "--root", dir, ...args], { encoding: "utf8", env: { ...e, ...env }, windowsHide: true, timeout: 120_000 });
  return { code: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
}
const readBaseline = (dir) => fs.readFileSync(path.join(dir, "test", "baseline.json"), "utf8");
const RUN = { timeout: 300_000 };

test("도구 실행: 기준선대로 돌면 0으로 끝나고, 숫자와 건너뛴 시험의 사유를 보여 준다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const r = cli(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("기준선 3개 모두 있음 · 통과 2 · 실패 0 · 건너뜀 1 · 사유 없는 건너뜀 0"), r.out);
  assert.ok(r.out.includes("환경 사유 — 1개") && r.out.includes("test/a.test.js › 건너뜀"), r.out);
  assert.ok(r.out.includes("문제 없음"), r.out);
});

test("도구 실행: 기준선 파일을 이전 것과 비교하지 않았으면, 결과표에 그렇다고 알린다", RUN, () => {
  // git으로 받은 폴더가 아니고 비교할 지점도 주지 않은 실행: 기준선 파일을 고쳤는지는 이 실행으로 알 수 없다
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const summary = path.join(dir, "summary.md");
  const r = cli(dir, [], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("기준선 파일을 이전 것과 비교하지 않았습니다"), r.out);
  assert.ok(fs.readFileSync(summary, "utf8").includes("기준선 파일을 이전 것과 비교하지 않았습니다"), "작업 요약에도 적힌다");
});

test("도구 실행: 자동 확인(CI)에서는 '개인 PC라서 건너뛴다'는 사유가 통하지 않는다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const r = cli(dir, [], { CI: "true" });
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("이 환경에서는 통하지 않는 사유로 건너뜀: test/a.test.js › 건너뜀 (사유: 환경 사유)"), r.out);
});

test("도구 실행: 환경 사유는 실제 환경과 맞을 때만 통한다 (git을 찾을 수 없는 곳, git으로 받지 않은 폴더, 윈도우의 Node.js 25.5 미만)", RUN, () => {
  const cases = [
    ["git이 필요한 시험", "git 없음", "git-missing"],
    ["git으로 받은 폴더에서만 도는 시험", "저장소 아님", "not-a-git-checkout"],
    ["가짜 실행 파일이 필요한 시험", "가짜 없음", "windows-node-below-25.5"],
  ];
  const baseline = fixtureBaseline(cases.map(([name]) => name));
  for (const [name, reason, when] of cases) {
    baseline.reasons[reason] = { on: [], when, why: "시험용으로 만든 사유 (그런 환경에서만 통한다)" };
    baseline.skips.env[reason] = [`test/a.test.js › ${name}`];
  }
  const body = FIXTURE + cases.map(([name, reason]) => `test(${JSON.stringify(name)}, { skip: ${JSON.stringify(reason)} }, () => {});\n`).join("");
  const dir = project({ "test/a.test.js": body, "test/baseline.json": baseline, "no-programs/readme.txt": "프로그램이 하나도 없는 폴더\n" });
  const refused = (r) => cases.map(([name, reason]) => r.out.includes(`이 환경에서는 통하지 않는 사유로 건너뜀: test/a.test.js › ${name} (사유: ${reason})`));
  const [major, minor] = process.versions.node.split(".").map(Number);
  const cannotBuildFake = process.platform === "win32" && (major < 25 || (major === 25 && minor < 5));

  // git을 찾을 수 없고, git으로 받은 폴더도 아니다 → 앞의 두 사유가 통한다
  const bare = cli(dir, [], { PATH: path.join(dir, "no-programs") });
  assert.deepEqual(refused(bare), [false, false, !cannotBuildFake], bare.out);
  assert.equal(bare.code, cannotBuildFake ? 0 : 1, bare.out);
  if (!gitExe) return; // 아래는 git이 있는 곳에서만 확인할 수 있다
  // git이 있다 → 'git 없음'은 통하지 않는다. git으로 받은 폴더는 아직 아니다
  assert.deepEqual(refused(cli(dir)).slice(0, 2), [true, false]);
  // git으로 받은 폴더처럼 .git이 있다 → '저장소 아님'도 통하지 않는다
  fs.mkdirSync(path.join(dir, ".git"));
  assert.deepEqual(refused(cli(dir)).slice(0, 2), [true, true]);
});

test("도구 실행: 기준선 파일 맨 앞에 편집기가 붙인 표시(BOM)가 있어도 읽는다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": `${String.fromCharCode(0xfeff)}${JSON.stringify(fixtureBaseline(), null, 2)}\n` });
  const r = cli(dir);
  assert.equal(r.code, 0, r.out);
});

test("도구 실행: 시험이 하나라도 실패하면 0이 아닌 값으로 끝난다", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE + 'test("깨짐", () => { throw new Error("일부러 낸 오류"); });\n',
    "test/baseline.json": fixtureBaseline(["깨짐"]),
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("실패: test/a.test.js › 깨짐"), r.out);
});

test("도구 실행: '할 일(todo)' 표시로 실패를 가려도 잡는다 (Node.js는 0으로 끝나지만 이 도구는 아니다)", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE + 'test("가려진 실패", { todo: true }, () => { throw new Error("일부러 낸 오류"); });\n',
    "test/baseline.json": fixtureBaseline(["가려진 실패"]),
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("'할 일(todo)' 표시: test/a.test.js › 가려진 실패"), r.out);
});

test("도구 실행: '실패 예상(expectFailure)' 표시로 실패를 가려도 잡는다", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE + 'test("실패 예상으로 가림", { expectFailure: true }, () => { throw new Error("일부러 낸 오류"); });\n',
    "test/baseline.json": fixtureBaseline(["실패 예상으로 가림"]),
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  // 이 표시를 아는 Node.js에서는 '통과'로 보고되므로 표시 자체를 잡고, 모르는 버전에서는 그냥 실패로 잡힌다
  assert.ok(r.out.includes("'실패 예상(expectFailure)' 표시: test/a.test.js › 실패 예상으로 가림") || r.out.includes("실패: test/a.test.js › 실패 예상으로 가림"), r.out);
});

test("도구 실행: 사유 없이 건너뛴 시험이 있으면 1로 끝난다", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE + 'test("그냥 건너뜀", { skip: true }, () => {});\n',
    "test/baseline.json": fixtureBaseline(["그냥 건너뜀"]),
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("사유 없이 건너뜀: test/a.test.js › 그냥 건너뜀"), r.out);
});

test("도구 실행: 묶음(describe)을 통째로 건너뛰면 1로 끝난다 (그 안의 시험이 하나도 보고되지 않기 때문)", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE + 'const { describe, it } = require("node:test");\ndescribe("숨긴 묶음", { skip: "환경 사유" }, () => { it("보이지 않는 시험", () => {}); });\n',
    "test/baseline.json": fixtureBaseline(),
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("묶음(describe)을 통째로 건너뛰거나 '할 일'로 표시함: test/a.test.js › 숨긴 묶음"), r.out);
});

test("도구 실행: 기준선에 있던 시험이 없어지면 1로 끝난다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline(["지워진 시험"]) });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("없어짐: test/a.test.js › 지워진 시험"), r.out);
  assert.ok(r.out.includes("기준선 4개 가운데 1개 없음"), r.out);
});

test("도구 실행: 등록하지 않은 새 시험은 걸리고, --add로 등록하면(덧붙이기만) 통과한다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE + 'test("새로 쓴 시험", () => {});\n', "test/baseline.json": fixtureBaseline() });
  const before = JSON.parse(readBaseline(dir));
  const first = cli(dir);
  assert.equal(first.code, 1, first.out);
  assert.ok(first.out.includes("등록되지 않은 새 시험: test/a.test.js › 새로 쓴 시험"), first.out);
  assert.ok(first.out.includes("--add"), "어떻게 등록하는지 알려 준다");
  assert.deepEqual(JSON.parse(readBaseline(dir)), before, "--add 없이는 파일을 고치지 않는다");

  const added = cli(dir, ["--add", "9-9"]);
  assert.equal(added.code, 0, added.out);
  const after = JSON.parse(readBaseline(dir));
  assert.deepEqual(after.added, [{ task: "9-9", tests: ["test/a.test.js › 새로 쓴 시험"] }]);
  assert.deepEqual({ ...after, added: [] }, before, "다른 항목은 그대로");
  assert.ok(readBaseline(dir).endsWith("}\n") && !readBaseline(dir).includes("\r"), "줄바꿈은 LF");
  assert.equal(cli(dir).code, 0, "등록한 뒤에는 그냥 돌려도 통과");
});

test("도구 실행: --add는 건너뛴 새 시험을 건너뜀 목록에도 적고, 그 뒤로는 다른 시험처럼 지킨다", RUN, () => {
  const reason = "이 운영체제에서는 못 돎";
  const baseline = fixtureBaseline();
  baseline.reasons[reason] = { on: [process.platform], why: "시험용으로 만든 사유 (지금 운영체제에서 통한다)" };
  const fresh = `test("새로 쓴 건너뛰는 시험", { skip: ${JSON.stringify(reason)} }, () => {});\n`;
  const dir = project({ "test/a.test.js": FIXTURE + fresh, "test/baseline.json": baseline });
  const added = cli(dir, ["--add", "9-9"]);
  assert.equal(added.code, 0, added.out);
  assert.deepEqual(JSON.parse(readBaseline(dir)).skips[process.platform], { [reason]: ["test/a.test.js › 새로 쓴 건너뛰는 시험"] });
  assert.equal(cli(dir).code, 0, "등록한 뒤에는 통과");
  // 돌던 시험을 같은 사유로 건너뛰게 바꾸면 걸린다
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});', `test("둘", { skip: ${JSON.stringify(reason)} }, () => {});`) + fresh);
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes(`돌던 시험이 건너뛰어짐: test/a.test.js › 둘 (사유: ${reason})`), r.out);
});

test("도구 실행: 시험 파일이 읽다가 죽으면 1로 끝나고, 그 파일의 시험이 없어졌다고 알려 준다", RUN, () => {
  const dir = project({
    "test/a.test.js": FIXTURE,
    "test/crash.test.js": 'const test = require("node:test");\ntest("돌기 전에 죽음", () => {});\nthrow new Error("일부러 낸 오류");\n',
    "test/baseline.json": { ...fixtureBaseline(), tests: [...fixtureBaseline().tests, "test/crash.test.js › 돌기 전에 죽음"] },
  });
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("없어짐: test/crash.test.js › 돌기 전에 죽음"), r.out);
  assert.ok(r.out.includes("실패: test/crash.test.js › (파일 전체)"), r.out);
});

test("도구 실행: test 폴더 안에 시험이 하나도 없는 .js 파일이 있으면 1로 끝난다 (시험이 조용히 사라지는 길이기 때문)", RUN, () => {
  // 도우미 파일을 test 폴더에 둔 경우
  const helper = project({ "test/a.test.js": FIXTURE, "test/helpers/util.js": "module.exports = { x: 1 };\n", "test/baseline.json": fixtureBaseline() });
  const h = cli(helper);
  assert.equal(h.code, 1, h.out);
  assert.ok(h.out.includes("시험이 하나도 없는 시험 파일: test/helpers/util.js"), h.out);
  // 시험 파일이 중간에 스스로 끝나서, 적혀 있는 시험이 하나도 돌지 않은 경우 (Node.js는 통과로 본다)
  const early = project({
    "test/a.test.js": FIXTURE,
    "test/early.test.js": 'const test = require("node:test");\ntest("못 도는 시험", () => {});\nprocess.exit(0);\n',
    "test/baseline.json": fixtureBaseline(),
  });
  const e = cli(early);
  assert.equal(e.code, 1, e.out);
  assert.ok(e.out.includes("시험이 하나도 없는 시험 파일: test/early.test.js"), e.out);
});

test("도구 실행: 실패나 다른 문제가 있는 실행에서는 --add를 붙여도 기준선 파일을 고치지 않는다", RUN, () => {
  // 시험 파일이 죽은 실행
  const crashed = project({
    "test/a.test.js": FIXTURE + 'test("새로 쓴 시험", () => {});\n',
    "test/crash.test.js": 'throw new Error("일부러 낸 오류");\n',
    "test/baseline.json": fixtureBaseline(),
  });
  // 사유 없는 건너뜀이 있는 실행 (시험 프로그램은 0으로 끝난다)
  const sloppy = project({
    "test/a.test.js": FIXTURE + 'test("새로 쓴 시험", () => {});\ntest("그냥 건너뜀", { skip: true }, () => {});\n',
    "test/baseline.json": fixtureBaseline(["그냥 건너뜀"]),
  });
  // 시험이 없는 파일이 있는 실행 (그 '파일 이름으로 된 시험'이 등록되면 안 된다)
  const helper = project({
    "test/a.test.js": FIXTURE + 'test("새로 쓴 시험", () => {});\n',
    "test/helpers/util.js": "module.exports = { x: 1 };\n",
    "test/baseline.json": fixtureBaseline(),
  });
  for (const dir of [crashed, sloppy, helper]) {
    const before = readBaseline(dir);
    const r = cli(dir, ["--add", "9-9"]);
    assert.equal(r.code, 1, r.out);
    assert.equal(readBaseline(dir), before, "기준선 파일은 그대로");
    assert.ok(r.out.includes("등록하지 않았습니다"), r.out);
  }
});

const preloadOption = (file) => ({ NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --require "${file.replace(/\\/g, "/")}"`.trim() });

test("도구 실행: 시험 프로그램이 0이 아닌 값으로 끝나면, 시험 쪽에 문제가 하나도 없어도 그 값 그대로 끝나고, 결과표에는 그 사실 하나만 문제로 적힌다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  // 시험을 돌리는 프로그램(node --test) 자신만 5로 끝나게 한다. 시험은 모두 통과한다.
  const preload = path.join(dir, "exit5.cjs");
  fs.writeFileSync(preload, 'if (process.execArgv.includes("--test")) process.on("exit", () => { process.exitCode = 5; });\n');
  const r = cli(dir, [], preloadOption(preload));
  assert.equal(r.code, 5, r.out);
  // 시험 쪽에서는 문제가 하나도 나오지 않았다. 그래도 결과표는 '문제 없음'이라고 하지 않고, 실패로 끝났다는 것과 끝난 값을 적는다
  // (끝난 값은 실패인데 결과표만 '문제 없음'이라고 나오면 안 된다)
  assert.ok(r.out.includes("기준선 3개 모두 있음 · 통과 2 · 실패 0 · 건너뜀 1 · 사유 없는 건너뜀 0"), r.out);
  assert.equal(r.out.includes("문제 없음"), false, r.out);
  assert.ok(r.out.includes("시험 프로그램(node --test)이 실패로 끝났습니다 (끝난 값 5)"), r.out);
  // 결과표에 적힌 문제는 그것 하나뿐이다 (이 시험의 전제 — 시험 쪽에서는 문제가 하나도 나오지 않았다 — 를 확인한다)
  assert.ok(r.out.includes("✖ 문제 1건"), r.out);
  // 그런 실행에서는 새 시험도 등록하지 않는다
  fs.appendFileSync(path.join(dir, "test", "a.test.js"), 'test("새로 쓴 시험", () => {});\n');
  const before = readBaseline(dir);
  const add = cli(dir, ["--add", "9-9"], preloadOption(preload));
  assert.equal(add.code, 5, add.out);
  assert.equal(readBaseline(dir), before, "기준선 파일은 그대로");
});

test("도구 실행: 시험 묶음의 뒷정리가 실패해서 시험 프로그램이 실패로 끝나면, 결과표도 '문제 없음'이라고 하지 않는다", RUN, () => {
  // 묶음(describe)의 뒷정리(after)에서 오류가 나면: 안의 시험은 통과로 보고되지만 묶음이 실패한다. node --test는 1로 끝난다 (Node.js 22처럼 0으로 끝나는 버전도 있다).
  // 묶음은 시험으로 세지 않으므로, 끝난 값을 결과표에 적지 않으면 '실패 0 · 문제 없음'이라고 나온 채 1로 끝나게 된다.
  const hook = ['const { describe, it, after } = require("node:test");', 'describe("묶음", () => {', '  after(() => { throw new Error("뒷정리에서 난 오류"); });', '  it("안쪽", () => {});', "});", ""].join("\n");
  const baseline = { ...fixtureBaseline(), tests: ["test/h.test.js › 묶음 › 안쪽"], skips: {} };
  const dir = project({ "test/h.test.js": hook, "test/baseline.json": baseline });
  const summary = path.join(dir, "summary.md");
  const r = cli(dir, [], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.code, 1, r.out);
  assert.equal(r.out.includes("문제 없음"), false, r.out);
  assert.ok(r.out.includes("묶음(describe) 실패: test/h.test.js › 묶음"), r.out);
  const md = fs.readFileSync(summary, "utf8");
  assert.equal(md.includes("문제 없음"), false, "작업 요약에도 '문제 없음'이라고 적지 않는다");
  assert.ok(md.includes("묶음(describe) 실패: test/h.test.js › 묶음"), md);
});

test("도구 실행: 시험 결과 기록을 읽을 수 없으면, 시험 프로그램이 0으로 끝났어도 통과시키지 않는다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  // 시험을 돌리는 프로그램이 끝날 때, 결과를 받아 적은 파일을 읽을 수 없는 내용으로 바꾸거나(garble) 지운다(remove)
  const spoil = { "garble.cjs": 'fs.writeFileSync(file, "{ 읽을 수 없는 기록")', "remove.cjs": "fs.rmSync(file, { force: true })" };
  for (const [name, action] of Object.entries(spoil)) {
    const preload = path.join(dir, name);
    fs.writeFileSync(
      preload,
      [
        'const fs = require("node:fs");',
        'if (process.execArgv.includes("--test")) process.on("exit", () => {',
        '  const files = process.execArgv.filter((a) => a.startsWith("--test-reporter-destination=")).map((a) => a.slice(a.indexOf("=") + 1));',
        `  for (const file of files) if (file !== "stdout") ${action};`,
        "});",
        "",
      ].join("\n"),
    );
    const r = cli(dir, [], preloadOption(preload));
    assert.equal(r.code, 1, `${name}\n${r.out}`);
    assert.ok(r.out.includes("시험 결과 기록을 읽지 못해서"), `${name}\n${r.out}`);
    assert.equal(r.out.includes("문제 없음"), false, `${name}\n${r.out}`);
  }
});

test("도구 실행: 도구가 쓴 임시 폴더를 남기지 않는다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline(), "tmp/readme.txt": "이 실행에서만 쓰는 임시 폴더\n" });
  const tmp = path.join(dir, "tmp");
  const r = cli(dir, [], { TEMP: tmp, TMP: tmp, TMPDIR: tmp });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(fs.readdirSync(tmp), ["readme.txt"]);
});

test("도구 실행: 설정 파일(.env)이 있는 폴더에서는 시험을 돌리지 않는다 (실제 봇 폴더 보호)", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline(), ".env": "DISCORD_BOT_TOKEN=secret-token-value\n" });
  const r = cli(dir);
  assert.equal(r.code, 2, r.out);
  assert.ok(r.out.includes(".env"), r.out);
  assert.equal(r.out.includes("secret-token-value"), false, "설정 파일의 내용은 출력하지 않는다");
  assert.equal(fs.existsSync(path.join(dir, "ran.txt")), false, "시험이 한 줄도 돌지 않았다");
  assert.equal(cli(dir, ["--allow-env"]).code, 0, "--allow-env를 붙였을 때만 돈다");
  assert.equal(fs.existsSync(path.join(dir, "ran.txt")), true);
});

test("도구 실행: 자동 확인에서는 결과표를 작업 요약 파일에도 적는다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const summary = path.join(dir, "summary.md");
  fs.writeFileSync(summary, "앞에 있던 내용\n");
  const r = cli(dir, [], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.code, 0, r.out);
  const md = fs.readFileSync(summary, "utf8");
  assert.ok(md.startsWith("앞에 있던 내용\n"), "있던 내용 뒤에 덧붙인다");
  assert.ok(md.includes("기준선 3개 모두 있음 · 통과 2 · 실패 0 · 건너뜀 1 · 사유 없는 건너뜀 0"), md);
  assert.ok(md.includes("test/a.test.js › 건너뜀"), md);
});

test("도구 실행: 안쪽 시험과 묶음(describe)도 이름표가 붙고, 센 숫자가 Node.js의 합계와 맞는다", RUN, () => {
  const nested = [
    'const { test, describe, it } = require("node:test");',
    'test("부모", async (t) => { await t.test("자식", () => {}); });',
    'describe("묶음", () => { it("안쪽", () => {}); });',
    'test("같은 이름", () => {});',
    'test("같은 이름", () => {});',
    "",
  ].join("\n");
  const N = "test/n.test.js › ";
  const baseline = { ...fixtureBaseline(), tests: [N + "부모 › 자식", N + "부모", N + "묶음 › 안쪽", N + "같은 이름", N + "같은 이름 #2"], skips: {} };
  const dir = project({ "test/n.test.js": nested, "test/baseline.json": baseline });
  const r = cli(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("기준선 5개 모두 있음 · 통과 5 · 실패 0 · 건너뜀 0 · 사유 없는 건너뜀 0"), r.out);
});

test("도구 실행: 옵션을 잘못 주거나 기준선 파일을 읽을 수 없으면 시험을 돌리지 않고 2로 끝난다", RUN, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const notRun = (r) => {
    assert.equal(r.code, 2, r.out);
    assert.equal(fs.existsSync(path.join(dir, "ran.txt")), false, "시험이 한 줄도 돌지 않았다");
    return r;
  };
  const unknown = notRun(cli(dir, ["--no-such-option"]));
  assert.ok(unknown.out.includes("쓰는 법"), unknown.out);
  notRun(cli(dir, ["--add"]));
  notRun(cli(dir, ["--add", "이름 에 빈칸"]));
  notRun(cli(dir, ["--baseline", path.join(dir, "no-such-file.json")]));
  fs.writeFileSync(path.join(dir, "empty.json"), "{}\n");
  notRun(cli(dir, ["--baseline", path.join(dir, "empty.json")]));
  // 모양이 망가진 기준선 파일 (건너뜀 목록 자리에 글자)
  const garbled = fixtureBaseline();
  garbled.skips.env = "test/a.test.js › 건너뜀";
  fs.writeFileSync(path.join(dir, "garbled.json"), JSON.stringify(garbled));
  const g = notRun(cli(dir, ["--baseline", path.join(dir, "garbled.json")]));
  assert.ok(g.out.includes("기준선 파일의 모양이 올바르지 않습니다"), g.out);
  // JSON이 아닌 파일을 기준선으로 주면, 그 파일의 내용을 화면에 내지 않는다 (실수로 .env를 가리킨 경우)
  fs.writeFileSync(path.join(dir, "secret.txt"), "DISCORD_BOT_TOKEN=secret-token-value\n");
  const s = notRun(cli(dir, ["--baseline", path.join(dir, "secret.txt")]));
  assert.equal(/DISCORD|secret-token/.test(s.out), false, s.out);
});

// ── 기준선 파일을 이전 것과 비교 (git) ────────────────
const gitExe = findOnPath("git", process.env.PATH, { isFile: (f) => fs.existsSync(f) });
const needsGit = { ...RUN, skip: gitExe ? false : "git이 없음" };
function gitRepo(dir) {
  const git = (...args) => {
    // 바깥에서 물려받은 GIT_DIR 같은 변수를 빼고 실행한다 (이 시험이 git 훅 안에서 돌 때, 훅을 부른 저장소가 아니라 이 폴더에서 일하게)
    const r = spawnSync(
      gitExe,
      ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
      { cwd: dir, encoding: "utf8", env: withoutGitLocation(process.env), windowsHide: true, timeout: 60_000 },
    );
    assert.equal(r.status, 0, `git ${args.join(" ")}\n${r.stdout}${r.stderr}`);
  };
  git("init", "-q");
  return git;
}
const commitAll = (git, message) => {
  git("add", "-A");
  git("commit", "-q", "-m", message);
};
// 그 폴더의 저장소에서 git으로 읽은 글을 돌려준다. gitRepo와 같이, 바깥에서 물려받은 GIT_DIR 같은 변수는 빼고 실행한다
// (이 시험이 git 훅 안에서 돌 때도 훅을 부른 저장소가 아니라 그 폴더의 저장소를 읽게)
const readGit = (dir, ...args) => spawnSync(gitExe, args, { cwd: dir, encoding: "utf8", env: withoutGitLocation(process.env), windowsHide: true, timeout: 60_000 }).stdout.trim();

test("시험 도우미: git 훅 안처럼 GIT_DIR · GIT_INDEX_FILE이 다른 저장소를 가리켜도, 시험용 저장소를 만들고 도구를 돌리는 일이 그 저장소를 건드리지 않는다", needsGit, () => {
  // '다른 저장소': 커밋이 하나 있는 저장소. git 훅 안에서는 git이 이런 변수로 '지금 커밋하던 저장소'를 가리켜 둔다.
  const other = project({ "real.txt": "실제 작업\n" });
  commitAll(gitRepo(other), "실제 저장소의 커밋");
  const inOther = (...args) => readGit(other, ...args);
  const state = () => ({ log: inOther("log", "--format=%s"), status: inOther("status", "--porcelain") });
  assert.deepEqual(state(), { log: "실제 저장소의 커밋", status: "" });

  const names = ["GIT_DIR", "GIT_INDEX_FILE"];
  const saved = names.map((name) => process.env[name]);
  let dir;
  let r;
  const otherGit = path.join(other, ".git").split(path.sep).join("/"); // git은 윈도우에서도 이 값을 /로 적는다
  process.env.GIT_DIR = otherGit;
  process.env.GIT_INDEX_FILE = `${otherGit}/index`;
  try {
    // 시험용 저장소를 만들어 커밋하고(gitRepo), 기준선 파일을 고친 뒤 도구를 돌린다(cli)
    dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
    commitAll(gitRepo(dir), "시험용 저장소의 커밋");
    fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
    const b = fixtureBaseline();
    b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
    fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
    r = cli(dir, ["--base", "HEAD"]);
  } finally {
    names.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
  }
  assert.deepEqual(state(), { log: "실제 저장소의 커밋", status: "" }, "다른 저장소에 커밋이 생기거나 그 색인이 바뀌지 않았다");
  assert.ok(fs.existsSync(path.join(dir, ".git")), "시험용 폴더에 저장소가 따로 생겼다");
  // 도구는 시험용 저장소의 이전 기준선 파일과 비교했다 (다른 저장소에는 기준선 파일이 없어서, 그쪽을 읽었다면 '처음 넣는 변경'이라며 통과한다)
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
});

test("시험 파일: 진짜 git 훅 안처럼 GIT_DIR · GIT_INDEX_FILE을 물려받은 채로 돌려도, 위의 도우미 시험이 통과하고 훅을 부른 저장소는 그대로다", needsGit, (t) => {
  // 이 시험이 시작한 안쪽 실행(아래) 안에서는 이 시험을 다시 돌리지 않는다. 안쪽 실행이 이 시험을 또 고르면 그 안에서 또 안쪽 실행을 시작해서 끝없이 자기를 부른다.
  // 통과가 아니라 건너뜀으로 남긴다 — 이 표시가 바깥에서 잘못 들어온 실행에서, 이 시험이 돌지 않은 것이 드러나게.
  if (process.env.CHECK_TESTS_INNER_RUN) return t.skip("안쪽 실행에서는 다시 돌리지 않음");
  // '훅을 부른 저장소': 커밋이 하나 있는 저장소. 이 시험 파일을 돌리는 프로그램에 GIT_DIR · GIT_INDEX_FILE로 이 저장소를 가리켜 준다
  // (위의 도우미 시험은 그 변수를 시험 안에서만 잠깐 넣는다 — 진짜 훅 안에서는 시험이 시작되기 전부터 들어 있다).
  const hook = project({ "real.txt": "훅을 부른 저장소\n" });
  commitAll(gitRepo(hook), "훅을 부른 저장소의 커밋");
  const state = () => ({ log: readGit(hook, "log", "--format=%s"), status: readGit(hook, "status", "--porcelain") });
  assert.deepEqual(state(), { log: "훅을 부른 저장소의 커밋", status: "" });
  const hookGit = path.join(hook, ".git").split(path.sep).join("/");
  const env = { ...process.env, GIT_DIR: hookGit, GIT_INDEX_FILE: `${hookGit}/index`, CHECK_TESTS_INNER_RUN: "1" };
  delete env.NODE_TEST_CONTEXT; // 안쪽 node --test가 '시험 파일 하나'처럼 굴지 않게
  // 바깥의 NODE_OPTIONS는 안쪽 실행에 넘기지 않는다: 거기에 시험 이름을 고르는 옵션이 들어 있으면 안쪽 실행이 아래 무늬 말고 다른 시험(이 시험 포함)도 고른다
  // (윈도우에서는 환경 변수 이름의 대소문자가 다를 수 있어서, 대소문자를 가리지 않고 뺀다)
  for (const name of Object.keys(env)) if (name.toUpperCase() === "NODE_OPTIONS") delete env[name];
  // 이 파일에서 위의 도우미 시험 하나만 골라 돌린다 (이 시험의 이름은 그 무늬에 걸리지 않는다 — 걸리면 끝없이 자기를 부른다)
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=^시험 도우미: git 훅 안처럼", fileURLToPath(import.meta.url)], {
    encoding: "utf8",
    env,
    windowsHide: true,
    timeout: 240_000,
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  assert.equal(r.status, 0, out);
  assert.match(out, /^# pass 1\r?$/m, out);
  assert.match(out, /^# fail 0\r?$/m, out);
  assert.deepEqual(state(), { log: "훅을 부른 저장소의 커밋", status: "" }, "훅을 부른 저장소에 커밋이 생기거나 그 색인이 바뀌지 않았다");
});

// ── 위의 '시험 파일: …' 시험이 자기를 다시 부르지 않는지 ──
// 그 시험은 이 시험 파일을 한 번 더 돌린다(안쪽 실행). 안쪽 실행이 그 시험을 또 고르면, 그 안에서 또 안쪽 실행을 시작해서 끝없이 자기를 부르게 된다
// (예: 시험 이름을 고르는 옵션이 NODE_OPTIONS로 들어와 안쪽 실행까지 따라간 경우).
// 아래 두 시험은 그 시험 하나만 골라 이 파일을 돌리면서, 먼저 읽히는 작은 프로그램(WATCH)으로 '이 파일을 또 돌리려는 시도'를 받아 적는다.
// WATCH는 허락한 횟수(CHECK_TESTS_WATCH_ALLOW)를 넘는 시도를 실제로 실행하지 않고 실패한 것으로 돌려준다
// — 그 시험이 잘못 고쳐져도, 그것을 알아내는 이 두 시험 때문에 실행이 끝없이 불어나지 않게.
const SELF = fileURLToPath(import.meta.url);
const WATCH = [
  'const cp = require("node:child_process");',
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  "const real = cp.spawnSync;",
  "cp.spawnSync = function (command, args, options) {",
  '  const again = Array.isArray(args) && args.includes("--test") && args.some((a) => path.basename(String(a)) === process.env.CHECK_TESTS_WATCH_FILE);',
  "  if (!again) return real.apply(this, arguments);",
  "  const env = (options && options.env) || process.env;",
  "  const pick = (name) => {",
  "    const key = Object.keys(env).find((k) => k.toUpperCase() === name);",
  "    return key === undefined ? null : env[key];",
  "  };",
  "  const depth = Number(process.env.CHECK_TESTS_WATCH_DEPTH || 0);",
  "  const allowed = depth < Number(process.env.CHECK_TESTS_WATCH_ALLOW || 0);",
  '  fs.appendFileSync(process.env.CHECK_TESTS_WATCH_RECORD, JSON.stringify({ depth, allowed, marker: pick("CHECK_TESTS_INNER_RUN"), nodeOptions: pick("NODE_OPTIONS") }) + "\\n");',
  '  if (!allowed) return { pid: 0, output: [null, "", "watch: not started"], stdout: "", stderr: "watch: not started", status: 1, signal: null };',
  "  return real.call(this, command, args, { ...options, env: { ...env, CHECK_TESTS_WATCH_DEPTH: String(depth + 1) } });",
  "};",
  'require("node:module").syncBuiltinESMExports(); // import로 가져다 쓰는 쪽(이 시험 파일)에도 바꾼 것이 보이게',
  "",
].join("\n");
// '시험 파일: …' 시험 하나만 골라 이 파일을 돌린다. allow: 이 파일을 또 돌리는 것을 몇 번까지 실제로 실행하게 둘지
// 돌려주는 것: 끝난 값, 출력, WATCH가 받아 적은 시도들
//   (depth: 몇 번째 안쪽에서 한 시도인지, allowed: 실제로 실행했는지, marker · nodeOptions: 그 실행에 넘기려던 환경의 CHECK_TESTS_INNER_RUN · NODE_OPTIONS)
function runHookFileTest(allow, env = {}) {
  const dir = project({ "watch.cjs": WATCH });
  const record = path.join(dir, "again.jsonl");
  // 이 시험을 돌리는 쪽에서 물려받은 것 가운데 결과를 바꿀 것은 뺀다. NODE_OPTIONS도 뺀다 — 거기에 시험 이름을 고르는 옵션이 있으면 이 실행이 그 시험 말고 다른 시험도 고른다
  const outer = withoutGitLocation(process.env);
  for (const name of Object.keys(outer)) if (["NODE_TEST_CONTEXT", "NODE_OPTIONS", "CHECK_TESTS_INNER_RUN", "CHECK_TESTS_WATCH_DEPTH"].includes(name.toUpperCase())) delete outer[name];
  // 이 실행의 NODE_OPTIONS에는 WATCH를 먼저 읽히는 옵션만 넣는다.
  // 윈도우에서는 환경 변수 이름의 대소문자가 달라도 같은 변수라서, 거기서는 일부러 이름을 다르게 적는다 — 그렇게 적힌 NODE_OPTIONS도 안쪽 실행에 넘어가지 않는지 보려고
  const optionsName = process.platform === "win32" ? "Node_Options" : "NODE_OPTIONS";
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=^시험 파일: 진짜 git 훅 안처럼", SELF], {
    encoding: "utf8",
    env: {
      ...outer,
      [optionsName]: `--require "${path.join(dir, "watch.cjs").replace(/\\/g, "/")}"`,
      CHECK_TESTS_WATCH_FILE: path.basename(SELF),
      CHECK_TESTS_WATCH_RECORD: record,
      CHECK_TESTS_WATCH_ALLOW: String(allow),
      ...env,
    },
    windowsHide: true,
    timeout: 240_000,
  });
  const again = fs.existsSync(record) ? fs.readFileSync(record, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  return { code: r.status, out: `${r.stdout || ""}${r.stderr || ""}`, again };
}

test("안쪽 실행: 이 시험 파일을 한 번 더 돌리는 시험은, 자기가 시작한 안쪽 실행 안에서는(CHECK_TESTS_INNER_RUN) 이 파일을 또 돌리지 않는다", needsGit, () => {
  // 안쪽 실행인 것처럼 표시를 넣고 그 시험만 골라 돌린다. 이 파일을 또 돌리려 하면 WATCH가 실행하지 않고 받아 적는다 (허락 0번)
  const r = runHookFileTest(0, { CHECK_TESTS_INNER_RUN: "1" });
  assert.deepEqual(r.again, [], `이 파일을 또 돌리려 하지 않았다\n${r.out}`);
  assert.equal(r.code, 0, r.out);
  // 그 시험은 통과가 아니라 건너뜀으로 남는다 (이 표시가 바깥에서 잘못 들어온 실행이 조용히 통과하지 않게)
  assert.match(r.out, /^[ \t]*ok \d+ - 시험 파일: 진짜 git 훅 안처럼[^\n]* # SKIP 안쪽 실행에서는 다시 돌리지 않음\r?$/m, r.out);
  assert.match(r.out, /^# pass 0\r?$/m, r.out);
  assert.match(r.out, /^# fail 0\r?$/m, r.out);
});

test("안쪽 실행: 이 시험 파일을 한 번 더 돌리는 시험은, 안쪽 실행에 표시(CHECK_TESTS_INNER_RUN)를 넣고 바깥의 NODE_OPTIONS는 넘기지 않는다", needsGit, () => {
  // 그 시험만 골라 돌린다 (안쪽 실행 한 번은 실제로 실행하게 둔다). WATCH를 NODE_OPTIONS로 읽히므로, 그 시험이 돌 때 NODE_OPTIONS에는 값이 들어 있다
  const r = runHookFileTest(1);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^# pass 1\r?$/m, r.out);
  assert.match(r.out, /^# fail 0\r?$/m, r.out);
  // 안쪽 실행은 한 번만 시작했고, 그 환경에는 표시가 들어 있으며 NODE_OPTIONS는 없다
  assert.deepEqual(r.again, [{ depth: 0, allowed: true, marker: "1", nodeOptions: null }], r.out);
});

test("도구 실행: GIT_DIR · GIT_INDEX_FILE이 다른 저장소를 가리키는 채로 실행돼도(git 훅 안), 시험 폴더의 저장소에서 이전 기준선 파일을 읽는다", needsGit, () => {
  const other = project({ "real.txt": "다른 저장소\n" });
  commitAll(gitRepo(other), "다른 저장소의 커밋");
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  // 시험 '둘'을 지우고 기준선 파일에서도 뺀다
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  // 다른 저장소의 HEAD에는 기준선 파일이 없고 origin/main도 없다. 도구가 그쪽을 읽으면 고친 것을 알아채지 못한다.
  const otherGit = path.join(other, ".git").split(path.sep).join("/");
  const hook = { GIT_DIR: otherGit, GIT_INDEX_FILE: `${otherGit}/index` };
  for (const args of [["--base", "HEAD"], []]) {
    const r = cli(dir, args, hook);
    assert.equal(r.code, 1, `${args.join(" ")}\n${r.out}`);
    assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), `${args.join(" ")}\n${r.out}`);
  }
});

test("도구 실행: GIT_DIR · GIT_INDEX_FILE이 다른 저장소를 가리키는 채로 실행돼도(git 훅 안), 도구가 돌리는 시험이 그 저장소에 커밋이나 설정을 남기지 않는다", needsGit, () => {
  const other = project({ "real.txt": "다른 저장소\n" });
  commitAll(gitRepo(other), "다른 저장소의 커밋");
  const state = () => ({
    log: readGit(other, "log", "--format=%s"),
    status: readGit(other, "status", "--porcelain"),
    config: fs.readFileSync(path.join(other, ".git", "config"), "utf8"),
  });
  const before = state();
  assert.equal(before.log, "다른 저장소의 커밋");
  // 시험 묶음 안에, 보통의 시험이 하듯이 물려받은 환경 그대로 git을 실행해서 저장소를 만들고 커밋하는 시험을 둔다
  // (봇의 시험들이 그렇게 한다 — 그 시험들을 고치지 않고, 도구가 시험을 돌릴 때 그 변수를 빼고 돌려야 한다)
  const commits = [
    'test("저장소를 만들어 커밋한다", () => {',
    '  const { spawnSync } = require("node:child_process");',
    '  const fs = require("node:fs");',
    '  const path = require("node:path");',
    '  const dir = path.join(__dirname, "..", "made-repo");',
    "  fs.mkdirSync(dir);",
    '  fs.writeFileSync(path.join(dir, "file.txt"), "made by the test\\n");',
    "  const git = (...args) => {",
    `    const r = spawnSync(${JSON.stringify(gitExe)}, ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8", windowsHide: true });`,
    '    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stdout}${r.stderr}`);',
    "  };",
    '  git("init", "-q");',
    '  git("config", "user.name", "inner");',
    '  git("config", "user.email", "inner@example.invalid");',
    '  git("add", "-A");',
    '  git("commit", "-q", "-m", "made by the test");',
    "});",
    "",
  ].join("\n");
  const dir = project({ "test/a.test.js": FIXTURE + commits, "test/baseline.json": fixtureBaseline(["저장소를 만들어 커밋한다"]) });
  const otherGit = path.join(other, ".git").split(path.sep).join("/");
  const r = cli(dir, [], { GIT_DIR: otherGit, GIT_INDEX_FILE: `${otherGit}/index` });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(state(), before, "다른 저장소에 커밋이 생기거나, 그 색인이나 설정이 바뀌지 않았다");
  // 시험이 만든 저장소와 커밋은 시험 폴더 안에 따로 생겼다
  assert.ok(fs.existsSync(path.join(dir, "made-repo", ".git")), r.out);
  assert.equal(readGit(path.join(dir, "made-repo"), "log", "--format=%s"), "made by the test");
});

test("도구 실행: --base로 준 지점의 기준선 파일과 비교해, 덧붙이기 말고 고쳤으면 1로 끝난다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  commitAll(gitRepo(dir), "기준");
  assert.equal(cli(dir, ["--base", "HEAD"]).code, 0, "고치지 않았으면 통과");
  // git을 찾을 수 없으면, 비교하지 못한 채 통과시키지 않는다
  fs.mkdirSync(path.join(dir, "no-programs"));
  const lost = cli(dir, ["--base", "HEAD"], { PATH: path.join(dir, "no-programs") });
  assert.equal(lost.code, 1, lost.out);
  assert.ok(lost.out.includes("git을 찾지 못해서 이전 것과 비교하지 못했습니다"), lost.out);

  // 시험 '둘'을 지우고 기준선 파일에서도 뺀다 → 시험 자체는 다 통과하지만, 기준선을 고친 것이 걸린다
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  assert.equal(cli(dir).code, 0, "비교할 지점을 주지 않으면 알 수 없다");
  const r = cli(dir, ["--base", "HEAD"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  // 환경변수로 줘도 같다 (자동 확인이 쓰는 방식)
  assert.equal(cli(dir, [], { CHECK_TESTS_BASE: "HEAD" }).code, 1);
  // 없는 지점이면 통과시키지 않는다
  const noRef = cli(dir, ["--base", "no-such-ref"]);
  assert.equal(noRef.code, 1, noRef.out);
  assert.ok(noRef.out.includes("비교할 지점(no-such-ref)을 찾지 못했습니다"), noRef.out);
});

test("도구 실행: 비교할 지점을 주지 않아도, 받아 둔 origin/main이 있으면 그것의 기준선 파일과 비교한다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  git("update-ref", "refs/remotes/origin/main", "HEAD"); // 원격 저장소의 main을 받아 둔 것처럼 만든다
  const same = cli(dir);
  assert.equal(same.code, 0, same.out);
  assert.ok(same.out.includes("origin/main"), same.out);
  assert.equal(same.out.includes("비교하지 않았습니다"), false, same.out);

  // 시험 '둘'을 지우고 기준선 파일에서도 뺀다 → 비교할 지점을 주지 않았어도, 기준선을 고친 것이 걸린다
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  assert.ok(r.out.includes("origin/main"), "무엇과 비교했는지 알려 준다");
  // 비교할 지점을 따로 주면 그쪽을 쓴다: 고친 것을 커밋한 뒤의 HEAD와 비교하면 달라진 것이 없다
  commitAll(git, "기준선을 고친 커밋");
  assert.equal(cli(dir, ["--base", "HEAD"]).code, 0, "따로 준 지점이 먼저다");
  assert.equal(cli(dir).code, 1, "주지 않으면 다시 origin/main과 비교한다");
});

// 시험 '둘'을 지우고 기준선 파일의 고정 목록에서도 뺀다 (덧붙이기 말고 고친 것 — 이전 것과 비교해야만 드러난다)
function dropTestTwo(dir) {
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
}

test("도구 실행: 지금 커밋이 받아 둔 origin/main 그 자체이면, 이전 것과 비교했다고 하지 않고 커밋하지 않은 변경만 비교했다고 알린다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  // 기준선 파일을 덧붙이기 말고 고친 커밋이 main에 그대로 들어간 뒤의 모습: 그 커밋이 곧 받아 둔 origin/main이다
  dropTestTwo(dir);
  commitAll(git, "기준선을 고친 커밋");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const r = cli(dir);
  // 커밋된 것끼리는 자기 자신과 비교하는 셈이라 걸릴 것이 없다. 그렇다면 '이전 것과 비교했다'고 말해서는 안 된다
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.includes("이전 것으로 삼았습니다"), false, r.out);
  assert.ok(r.out.includes("커밋하지 않은 변경만"), r.out);
  // 알림이 일러 주는 대로 그 앞 커밋과 비교시키면 걸린다
  const asked = cli(dir, ["--base", "HEAD~1"]);
  assert.equal(asked.code, 1, asked.out);
  assert.ok(asked.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), asked.out);
  // 커밋하지 않은 변경은 실제로 비교한다: 고정인 값을 고쳐 두면 걸린다
  const b = JSON.parse(readBaseline(dir));
  b.base = "다른 값";
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  const edited = cli(dir);
  assert.equal(edited.code, 1, edited.out);
  assert.ok(edited.out.includes("기준 지점(base)이나 그날 기록한 숫자(recorded)가 바뀌었습니다"), edited.out);
});

// 내 작업이 갈라져 나온 뒤에 main이 더 나아간 모습을 만든다:
//   C1(기준) ── C2(main: 새 시험 '셋'을 등록)  ← 받아 둔 origin/main
//     └ work 가지 (C1에서 갈라짐. 돌려줄 때는 여기에 서 있다)
function aheadMain() {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  git("branch", "work");
  fs.appendFileSync(path.join(dir, "test", "a.test.js"), 'test("셋", () => {});\n');
  const added = cli(dir, ["--add", "0-2"]);
  assert.equal(added.code, 0, added.out);
  commitAll(git, "main: 새 시험을 등록");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "work");
  return { dir, git };
}

test("도구 실행: 받아 둔 origin/main이 지금 커밋보다 앞서 있기만 하면(내가 더한 커밋은 없음), 앞선 쪽에만 있는 시험 때문에 실패하지 않는다", needsGit, () => {
  const { dir } = aheadMain();
  const r = cli(dir);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.includes("빠졌습니다"), false, r.out);
  assert.ok(r.out.includes("커밋하지 않은 변경만"), r.out);
  // 새 시험을 등록하는 실행도 실패로 끝나지 않는다
  fs.appendFileSync(path.join(dir, "test", "a.test.js"), 'test("넷", () => {});\n');
  const add = cli(dir, ["--add", "0-3"]);
  assert.equal(add.code, 0, add.out);
  assert.deepEqual(JSON.parse(readBaseline(dir)).added, [{ task: "0-3", tests: ["test/a.test.js › 넷"] }]);
});

test("도구 실행: 받아 둔 origin/main과 내 작업이 서로 갈라져 나아갔으면, 갈라져 나온 지점의 기준선 파일과 비교한다 (앞선 쪽에만 있는 시험 때문에 실패하지 않는다)", needsGit, () => {
  const { dir, git } = aheadMain();
  // 내 작업: 새 시험 '넷'을 쓰고 등록해서 커밋한다
  fs.appendFileSync(path.join(dir, "test", "a.test.js"), 'test("넷", () => {});\n');
  const add = cli(dir, ["--add", "0-3"]);
  assert.equal(add.code, 0, add.out);
  commitAll(git, "내 작업: 새 시험을 등록");
  const r = cli(dir);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.includes("빠졌습니다"), false, r.out);
  assert.ok(r.out.includes("갈라져 나온 지점"), r.out);
});

test("도구 실행: 갈라져 나온 지점과 비교할 때도, 내 작업이 기준선 파일을 덧붙이기 말고 고친 것은 걸린다", needsGit, () => {
  const { dir, git } = aheadMain();
  dropTestTwo(dir);
  commitAll(git, "내 작업: 기준선을 고친 커밋");
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  assert.equal(r.out.includes("빠졌습니다"), false, `앞선 쪽에만 있는 시험은 문제로 세지 않는다\n${r.out}`);
});

// 내 작업이 '한 커밋으로 합치기(squash)'로 main에 들어간 뒤의 모습을 만든다:
//   C1(기준선 파일을 넣기 전) ── S (받아 둔 origin/main: 내용은 W1과 같지만, W1과 이어져 있지 않다)
//     └ W1(내 작업: 기준선 파일을 넣음)  ← work 가지 (돌려줄 때는 여기에 서 있다)
// 갈라져 나온 지점은 C1인데, 거기에는 기준선 파일이 아직 없다.
function squashedIntoMain() {
  const dir = project({ "test/a.test.js": FIXTURE });
  const git = gitRepo(dir);
  commitAll(git, "기준선 파일을 넣기 전");
  git("checkout", "-q", "-b", "work");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(fixtureBaseline(), null, 2) + "\n");
  commitAll(git, "내 작업: 기준선 파일을 넣음");
  git("checkout", "-q", "--detach", "HEAD~1");
  git("merge", "-q", "--squash", "work");
  git("commit", "-q", "-m", "main: 내 작업을 한 커밋으로 합쳐 넣음");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "work");
  return { dir, git };
}

test("도구 실행: 갈라져 나온 지점에 기준선 파일이 아직 없으면(내 작업이 한 커밋으로 합쳐져 main에 들어간 뒤 등), 받아 둔 origin/main의 기준선 파일과 비교한다", needsGit, () => {
  const { dir, git } = squashedIntoMain();
  const same = cli(dir);
  assert.equal(same.code, 0, `고친 것이 없으면 통과한다\n${same.out}`);
  // 이어서 한 작업이 시험 '둘'을 지우고 기준선 파일에서도 뺀다 → main에 이미 등록된 시험을 뺀 것이 걸린다
  // (갈라져 나온 지점과 비교하면, 거기에는 기준선 파일이 없어서 '처음 넣는 변경'이라며 통과한다)
  dropTestTwo(dir);
  commitAll(git, "내 작업: 기준선을 고친 커밋");
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  assert.ok(r.out.includes("받아 둔 origin/main의 기준선 파일을 이전 것으로 삼았습니다"), r.out);
  // 고친 것이 없을 때도, 받아 둔 origin/main에 기준선 파일이 이미 있으므로 '처음 넣는 변경'이라고 하지 않았다
  assert.equal(same.out.includes("처음 넣는 변경"), false, same.out);
});

test("도구 실행: 받아 둔 origin/main과 이어진 이력이 없어서 갈라져 나온 지점을 찾을 수 없으면, 받아 둔 origin/main 그 자체와 비교한다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  // 앞의 커밋과 이어지지 않는 새 가지를 만들고, 거기서 기준선 파일을 덧붙이기 말고 고쳐 커밋한다
  git("checkout", "-q", "--orphan", "alone");
  dropTestTwo(dir);
  commitAll(git, "이어지지 않는 커밋");
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  assert.ok(r.out.includes("받아 둔 origin/main의 기준선 파일을 이전 것으로 삼았습니다"), r.out);
});

test("도구 실행: origin/main이라는 이름의 가지나 이름표가 따로 있어도, 받아 둔 origin/main(refs/remotes/origin/main)과 비교한다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const git = gitRepo(dir);
  commitAll(git, "기준");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  dropTestTwo(dir);
  commitAll(git, "기준선을 고친 커밋");
  const before = cli(dir);
  assert.equal(before.code, 1, before.out);
  assert.ok(before.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), before.out);
  // 같은 이름의 가지와 이름표를 지금 커밋에 만든다. 이름만 주면 git은 받아 둔 것보다 이름표 · 가지를 먼저 고른다
  // — 그러면 '지금 커밋 그 자체'와 비교하게 되어, 커밋된 고침이 드러나지 않는다.
  git("branch", "origin/main");
  git("tag", "origin/main");
  const r = cli(dir);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
  assert.ok(r.out.includes("받아 둔 origin/main의 기준선 파일을 이전 것으로 삼았습니다"), r.out);
});

test("도구 실행: 비교할 지점에 기준선 파일이 아직 없으면(처음 넣는 변경) 그렇다고 알리고 통과한다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE });
  commitAll(gitRepo(dir), "기준선 파일을 넣기 전");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(fixtureBaseline(), null, 2) + "\n");
  const r = cli(dir, ["--base", "HEAD"]);
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.includes("기준선 파일이 아직 없습니다 (처음 넣는 변경)"), r.out);
});

test("도구 실행: 비교할 지점에 기준선 파일이 있는데 지금 읽은 파일은 거기 없으면(링크를 거쳐 읽은 경우 등), 처음 넣는 변경으로 알고 통과시키지 않는다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  commitAll(gitRepo(dir), "기준");
  // 시험 '둘'을 지우고, 그것을 뺀 기준선 파일을 다른 폴더(store)에 둔다. 그 폴더를 가리키는 링크(linked)도 만든다.
  // 링크를 거쳐 읽으면 실제 경로(store/baseline.json)로 풀리는데, 비교할 지점에는 그 경로의 파일이 없다.
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.mkdirSync(path.join(dir, "store"));
  fs.writeFileSync(path.join(dir, "store", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  fs.symlinkSync(path.join(dir, "store"), path.join(dir, "linked"), "junction"); // 윈도우: 관리자 권한 없이 만들 수 있는 폴더 링크. 다른 곳: 보통의 링크
  for (const asked of [path.join(dir, "linked", "baseline.json"), path.join(dir, "store", "baseline.json")]) {
    const r = cli(dir, ["--baseline", asked, "--base", "HEAD"]);
    assert.equal(r.code, 1, `${asked}\n${r.out}`);
    assert.ok(r.out.includes("지금 읽은 기준선 파일(store/baseline.json)은 그 지점에 없습니다"), `${asked}\n${r.out}`);
    assert.equal(r.out.includes("처음 넣는 변경"), false, `${asked}\n${r.out}`);
  }
});

test("도구 실행: 비교할 지점에 늘 있는 자리의 기준선 파일이 있으면, 다른 자리의 기준선 파일로 읽은 실행은 (그 파일이 그 지점에 있어도) 통과시키지 않는다", needsGit, () => {
  // 기준 커밋에 기준선 파일이 두 벌 있다: 늘 있는 자리의 것(test/baseline.json — 시험 3개)과, 시험 '둘'을 뺀 것(store/baseline.json)
  const loose = fixtureBaseline();
  loose.tests = loose.tests.filter((id) => id !== "test/a.test.js › 둘");
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline(), "store/baseline.json": loose });
  commitAll(gitRepo(dir), "기준");
  // 시험 '둘'을 지운다. store 쪽 파일로 읽으면 '사라진 시험'이 없고, 그 파일은 비교할 지점의 자기 자신과 똑같다
  // — 자기 자신하고만 비교하면, 늘 있는 자리의 기준선 파일(시험 3개)은 한 번도 보지 않은 채 통과한다.
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  fs.symlinkSync(path.join(dir, "store"), path.join(dir, "linked"), "junction"); // 링크를 거쳐 읽어도 같다
  for (const asked of [path.join(dir, "store", "baseline.json"), path.join(dir, "linked", "baseline.json")]) {
    const r = cli(dir, ["--baseline", asked, "--base", "HEAD"]);
    assert.equal(r.code, 1, `${asked}\n${r.out}`);
    assert.ok(r.out.includes("지금 읽은 기준선 파일은 다른 파일(store/baseline.json)입니다"), `${asked}\n${r.out}`);
  }
  // 늘 있는 자리의 파일로 읽으면, 지운 시험이 '사라진 시험'으로 그대로 걸린다
  const usual = cli(dir, ["--base", "HEAD"]);
  assert.equal(usual.code, 1, usual.out);
  assert.equal(usual.out.includes("다른 파일"), false, usual.out);
});

test("도구 실행: 비교할 지점의 기준선 파일을 읽을 수 없으면 통과시키지 않는다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": "{ 읽을 수 없는 파일" });
  commitAll(gitRepo(dir), "깨진 기준선");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(fixtureBaseline(), null, 2) + "\n");
  const r = cli(dir, ["--base", "HEAD"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일을 읽지 못했습니다"), r.out);
});

test("도구 실행: 비교할 지점의 이름이 이상하거나 기준선 파일이 폴더 밖에 있으면, 비교하지 못한 채 통과시키지 않는다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  commitAll(gitRepo(dir), "기준");
  // git 옵션처럼 보이는 이름은 git에 넘기지 않는다
  const odd = cli(dir, [], { CHECK_TESTS_BASE: "-c" });
  assert.equal(odd.code, 1, odd.out);
  assert.ok(odd.out.includes("이름이 올바르지 않습니다"), odd.out);
  // 폴더 밖의 기준선 파일은 그 지점의 것과 비교할 수 없다
  const outside = project({ "baseline.json": fixtureBaseline() });
  const far = cli(dir, ["--baseline", path.join(outside, "baseline.json"), "--base", "HEAD"]);
  assert.equal(far.code, 1, far.out);
  assert.ok(far.out.includes("폴더 밖"), far.out);
});

test("도구 실행: 시험하는 폴더 안에 있는 'git'이라는 이름의 프로그램을 실행하지 않는다", needsGit, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  commitAll(gitRepo(dir), "기준");
  // 폴더 안에 가짜 git을 둔다. 이것이 실행되면 아무 일도 하지 않고 1로 끝나서, 도구는 '비교할 지점을 찾지 못했다'며 실패한다.
  let env = {};
  if (process.platform === "win32") {
    // 윈도우는 이름만 주고 실행하면 '지금 폴더'를 먼저 찾는다. node.exe를 git.exe라는 이름으로 둔다 (git 명령을 받으면 1로 끝난다)
    fs.copyFileSync(process.execPath, path.join(dir, "git.exe"));
    // '지금 폴더는 찾지 않는다'는 윈도우 설정(NoDefaultCurrentDirectoryInExePath)이 켜진 환경이면, 이 시험에서는 끄고(기본값으로) 돌린다
    for (const key of Object.keys(process.env)) if (key.toLowerCase() === "nodefaultcurrentdirectoryinexepath") env[key] = undefined;
  } else {
    // 리눅스·macOS는 PATH에 '지금 폴더(.)'가 들어 있을 때 그렇다
    fs.writeFileSync(path.join(dir, "git"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    env = { PATH: `.${path.delimiter}${process.env.PATH}` };
  }
  const r = cli(dir, ["--base", "HEAD"], env);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.includes("찾지 못했습니다"), false, r.out);
});

test("도구 실행: 기준선 파일의 경로를 대소문자만 다르게 줘도, 처음 넣는 변경으로 잘못 알고 통과시키지 않는다", { ...needsGit, skip: !gitExe ? "git이 없음" : process.platform === "win32" ? false : "윈도우에서만" }, () => {
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  commitAll(gitRepo(dir), "기준");
  fs.writeFileSync(path.join(dir, "test", "a.test.js"), FIXTURE.replace('test("둘", () => {});\n', ""));
  const b = fixtureBaseline();
  b.tests = b.tests.filter((id) => id !== "test/a.test.js › 둘");
  fs.writeFileSync(path.join(dir, "test", "baseline.json"), JSON.stringify(b, null, 2) + "\n");
  const r = cli(dir, ["--baseline", path.join(dir, "TEST", "Baseline.json"), "--base", "HEAD"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("기준선 파일: 기준선 시험 목록(tests)이 바뀌었습니다"), r.out);
});

// ── 묶어 둔 가짜 Claude (0-5) ─────────────────────────
// 윈도우의 Node.js 25.5 미만에서는 시험이 가짜 Claude를 스스로 묶지 못한다. 자동 확인이 미리 묶어 FAKE_BIN_DIR로 넘기면,
// 가짜 Claude를 쓰는 시험이 모두 그것을 쓰고, 그 실행에서는 '만들 수 없음' 사유로 건너뛸 수 없다 (묶었는데 안 돈 것을 숨기지 않게).
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

test("가짜 Claude: 묶어 둔 폴더(FAKE_BIN_DIR)를 주면 그 안의 실행 파일을 쓰고, 없으면 직접 묶지 않으며, 윈도우가 아니면 폴더를 보지 않는다", () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fake-bins-")));
  made.push(dir);
  for (const name of ["fake-claude", "fake-claude-script"]) fs.writeFileSync(path.join(dir, `${name}.exe`), "");
  const win = { env: { FAKE_BIN_DIR: dir }, platform: "win32" };
  assert.equal(fakeClaudeBin("fake-claude.cjs", win), path.join(dir, "fake-claude.exe"));
  assert.equal(fakeClaudeBin(undefined, win), path.join(dir, "fake-claude-script.exe"), "이름을 주지 않으면 대본용");
  assert.equal(fakeClaudeBin("fake-claude-session.cjs", win), null, "묶은 폴더에 없으면 null (부르는 쪽이 건너뛰고, 결과표가 그 건너뜀을 받아 주지 않는다)");
  const elsewhere = fakeClaudeBin("fake-claude-session.cjs", { env: { FAKE_BIN_DIR: dir }, platform: "linux" });
  assert.ok(elsewhere && !elsewhere.startsWith(dir) && elsewhere.endsWith("fake-claude-session.cjs"), String(elsewhere));
  const plain = fakeClaudeBin("fake-claude-session.cjs", { env: {}, platform: "linux" });
  assert.equal(plain, elsewhere, "폴더를 주지 않으면 지금처럼 스크립트를 그대로 쓴다");
});

const FAKE_REASON = "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
test("비교: 가짜 Claude를 묶어 준 실행에서는 '가짜 Claude를 만들 수 없음' 사유로 건너뛸 수 없다", () => {
  const b = BASE();
  b.reasons[FAKE_REASON] = { on: [], when: "windows-node-below-25.5", why: "시험용으로 만든 사유" };
  b.skips.env[FAKE_REASON] = [A + "하나"];
  const run = { ...WIN, [A + "하나"]: ["skip", FAKE_REASON] };
  const old = W("win32", { node: "v20.20.2", ci: true });
  assert.equal(countProblems(problemsOf(run, old, b)), 0, "묶어 주지 않았으면 지금처럼 통한다");
  assert.deepEqual(problemsOf(run, old, b).envSkipped, [{ id: A + "하나", reason: FAKE_REASON }]);
  assert.deepEqual(problemsOf(run, { ...old, fakeBins: true }, b).conditionFalse, [{ id: A + "하나", reason: FAKE_REASON }]);
});

test("도구 실행: FAKE_BIN_DIR을 받은 실행에서는 '가짜 Claude를 만들 수 없음' 사유의 건너뜀이 실패가 된다", RUN, () => {
  const baseline = fixtureBaseline(["가짜가 필요한 시험"]);
  baseline.reasons["가짜 없음"] = { on: [], when: "windows-node-below-25.5", why: "시험용으로 만든 사유" };
  baseline.skips.env["가짜 없음"] = ["test/a.test.js › 가짜가 필요한 시험"];
  const body = FIXTURE + 'test("가짜가 필요한 시험", { skip: "가짜 없음" }, () => {});\n';
  const dir = project({ "test/a.test.js": body, "test/baseline.json": baseline });
  const refused = (r) => r.out.includes("이 환경에서는 통하지 않는 사유로 건너뜀: test/a.test.js › 가짜가 필요한 시험 (사유: 가짜 없음)");
  // 넘겨주지 않았으면: 윈도우의 Node.js 25.5 미만에서만 통한다 (자동 확인의 윈도우 Node.js 20 · 22 · 24에서 둘의 차이가 실제로 확인된다)
  const [major, minor] = process.versions.node.split(".").map(Number);
  const cannotBuildFake = process.platform === "win32" && (major < 25 || (major === 25 && minor < 5));
  const plain = cli(dir);
  assert.equal(refused(plain), !cannotBuildFake, plain.out);
  assert.equal(plain.code, cannotBuildFake ? 0 : 1, plain.out);
  // 넘겨줬으면: 어디서든 통하지 않는다
  const r = cli(dir, [], { FAKE_BIN_DIR: dir });
  assert.equal(r.code, 1, r.out);
  assert.ok(refused(r), r.out);
});

// ── 묶음(describe)의 실패 (0-5) ───────────────────────
// Node.js 22처럼 묶음의 준비·뒷정리(before·after)가 실패해도 node --test가 0으로 끝나는 버전이 있다 (Node.js에서 고친 문제: nodejs/node#62282).
// 끝난 값에만 기대면 결과표가 '문제 없음'이라고 하므로, 실패한 묶음을 결과에서 직접 찾아 문제로 적는다.
// 안쪽 시험이 실패해서 따라 실패한 묶음은 그 시험이 이미 실패로 적히므로 한 번 더 적지 않는다.
test("결과 분류: 실패한 묶음(suite)을 실패 종류와 함께 따로 모은다 (통과·건너뜀·할 일 묶음은 넣지 않는다)", () => {
  const f = F("a.test.js");
  const r = classify(
    [
      ev("start", f, "뒷정리 실패"),
      ev("start", f, "안쪽", { nesting: 1 }),
      ev("pass", f, "안쪽", { nesting: 1, kind: "test" }),
      ev("fail", f, "뒷정리 실패", { kind: "suite", failure: "hookFailed" }),
      ev("start", f, "멀쩡함"),
      ev("pass", f, "멀쩡함", { kind: "suite" }),
      ev("fail", f, "건너뛴 묶음", { kind: "suite", skip: "사유" }),
    ],
    ROOT,
  );
  assert.deepEqual(r.suiteFailures, [{ id: "test/a.test.js › 뒷정리 실패", failure: "hookFailed" }]);
  assert.deepEqual(r.counts, { tests: 1, pass: 1, fail: 0, skip: 0, todo: 0 }, "묶음은 여전히 시험으로 세지 않는다");
});

const SUITE = "test/a.test.js › 묶음";
const withSuites = (statuses, suiteFailures) => ({ ...result(statuses), suiteFailures });
test("비교: 안쪽 시험이 모두 통과했는데 묶음이 실패했으면 문제다 (시험 프로그램이 0으로 끝났어도)", () => {
  const p = compare(withSuites(WIN, [{ id: SUITE, failure: "hookFailed" }]), BASE(), W("win32"));
  assert.deepEqual(p.suiteFailed, [SUITE]);
  assert.equal(countProblems(p), 1);
  const text = formatReport({ result: result(WIN), baseline: BASE(), problems: p, baseProblems: [], platform: "win32", node: "v22.23.5" });
  assert.ok(text.includes(`묶음(describe) 실패: ${SUITE}`), text);
  assert.equal(text.includes("문제 없음"), false, text);
});

test("비교: 안쪽 시험이 실패해서 따라 실패한 묶음은 한 번 더 적지 않지만, 다른 묶음의 따로 난 실패는 적는다", () => {
  const b = BASE();
  b.tests.push(`${SUITE} › 안쪽`);
  const run = { ...WIN, [`${SUITE} › 안쪽`]: "fail" };
  const cascade = { id: SUITE, failure: "subtestsFailed" };
  const p = compare(withSuites(run, [cascade]), b, W("win32"));
  assert.deepEqual(p.failed, [`${SUITE} › 안쪽`]);
  assert.deepEqual(p.suiteFailed, [], "같은 원인을 두 번 적지 않는다");
  const other = { id: "test/a.test.js › 다른 묶음", failure: "hookFailed" };
  assert.deepEqual(compare(withSuites(run, [cascade, other]), b, W("win32")).suiteFailed, [other.id]);
  // 안쪽 묶음이 실패해서 따라 실패한 바깥 묶음도 한 번만 (안쪽 묶음만) 적는다
  const inner = { id: `${SUITE} › 안쪽 묶음`, failure: "hookFailed" };
  assert.deepEqual(compare(withSuites(WIN, [inner, cascade]), BASE(), W("win32")).suiteFailed, [inner.id]);
  // '안쪽이 실패해서'라고 하는데 실패한 안쪽이 보이지 않으면, 놓치지 않게 적는다. 실패 종류를 모르면 적는다
  assert.deepEqual(compare(withSuites(WIN, [cascade]), BASE(), W("win32")).suiteFailed, [SUITE]);
  assert.deepEqual(compare(withSuites(WIN, [{ id: SUITE }]), BASE(), W("win32")).suiteFailed, [SUITE]);
});

const HOOK_FAIL = ['const { describe, it, after } = require("node:test");', 'describe("묶음", () => {', '  after(() => { throw new Error("뒷정리에서 난 오류"); });', '  it("안쪽", () => {});', "});", ""].join("\n");
test("도구 실행: 안쪽 묶음의 뒷정리 실패와 다른 묶음 안 시험의 실패가 함께 있으면, 원인마다 한 번씩 적고(따라 실패한 바깥 묶음은 적지 않음) 결과표와 작업 요약 모두 1로 끝난다", RUN, () => {
  // 실제 Node.js가 보내는 실패 종류(hookFailed · subtestsFailed)로 확인한다 (위 비교 시험은 사건을 손으로 만든 것)
  const body = [
    'const { describe, it, after } = require("node:test");',
    'describe("바깥", () => { describe("안쪽 묶음", () => { after(() => { throw new Error("뒷정리에서 난 오류"); }); it("가", () => {}); }); });',
    'describe("다른 묶음", () => { it("나", () => { throw new Error("시험 실패"); }); });',
    "",
  ].join("\n");
  const baseline = { ...fixtureBaseline(), tests: ["test/h.test.js › 바깥 › 안쪽 묶음 › 가", "test/h.test.js › 다른 묶음 › 나"], skips: {} };
  const dir = project({ "test/h.test.js": body, "test/baseline.json": baseline });
  const summary = path.join(dir, "summary.md");
  const r = cli(dir, [], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.code, 1, r.out);
  const md = fs.readFileSync(summary, "utf8");
  for (const out of [r.out, md]) {
    const lines = out.split(/\r?\n/);
    const said = (text) => lines.filter((l) => l.includes(text)).length;
    assert.equal(said("묶음(describe) 실패: test/h.test.js › 바깥 › 안쪽 묶음"), 1, out);
    assert.equal(said("실패: test/h.test.js › 다른 묶음 › 나"), 1, out);
    assert.equal(lines.some((l) => /묶음\(describe\) 실패: test\/h\.test\.js › (바깥|다른 묶음)\s*$/.test(l)), false, `따라 실패한 묶음은 적지 않는다\n${out}`);
    assert.equal(out.includes("문제 없음"), false, out);
  }
});

test("도구 실행: 묶음이 실패한 실행에서는 --add를 붙여도 새 시험을 기준선에 등록하지 않는다", RUN, () => {
  const baseline = { ...fixtureBaseline(), tests: ["test/h.test.js › 묶음 › 안쪽"], skips: {} };
  const dir = project({ "test/h.test.js": HOOK_FAIL + 'require("node:test")("새로 쓴 시험", () => {});\n', "test/baseline.json": baseline });
  const before = readBaseline(dir);
  const r = cli(dir, ["--add", "0-5"]);
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.includes("새 시험을 등록하지 않았습니다"), r.out);
  assert.equal(readBaseline(dir), before);
});

test("도구 실행: 시험 프로그램이 0이 아닌 값으로 끝나면, 작업 요약에도 끝난 값을 적고 '문제 없음'이라고 하지 않는다", RUN, () => {
  // 화면 출력은 앞의 '끝난 값 5' 시험이 확인한다. 여기서는 같은 상황의 작업 요약(GITHUB_STEP_SUMMARY)을 본다
  const dir = project({ "test/a.test.js": FIXTURE, "test/baseline.json": fixtureBaseline() });
  const preload = path.join(dir, "exit5.cjs");
  fs.writeFileSync(preload, 'if (process.execArgv.includes("--test")) process.on("exit", () => { process.exitCode = 5; });\n');
  const summary = path.join(dir, "summary.md");
  const r = cli(dir, [], { ...preloadOption(preload), GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.code, 5, r.out);
  const md = fs.readFileSync(summary, "utf8");
  assert.ok(md.includes("시험 프로그램(node --test)이 실패로 끝났습니다 (끝난 값 5)"), md);
  assert.equal(md.includes("문제 없음"), false, md);
});
