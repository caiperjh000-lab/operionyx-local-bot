// 지금 동작 고정 시험 (2) — Claude에 넘기는 환경변수 이름, 표준 입력, 화면(카드), 실패 문구.
// 기준 파일(test/fixtures/behavior-golden.json)과 한 글자씩 비교한다. 운영체제마다 일부러 다른 줄만 운영체제별 기준을 따로 둔다.
// 기준 파일은 main의 2b9c570(PR #6~#10까지 합쳐진 봇) 동작을 찍은 것이다 (처음 기준은 6576fda). 기능 스위치를 켜지 않았는데 여기가 달라지면 이 시험이 실패한다.
// 봇은 시험마다 따로 띄운 프로세스에서 돌린다 (tools/argv-case.mjs). 실제 Claude와 디스코드는 쓰지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";
import {
  NEEDLE, OUTCOME_CODES, TRICKY_REQUEST, behaviorCaseNames, readGolden, recordEnvFileCard, recordEnvNames, recordFailures, recordScreens, recordStdin,
  recordTimeoutAndLimit, sameAsGolden,
} from "../tools/argv-case.mjs";

const golden = readGolden("behavior-golden.json");
const FAKE = process.env.FAKE_SCRIPT_BIN || fakeClaudeBin();
const needsFake = { skip: FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)", timeout: 180_000 };
const noFakeNeeded = { timeout: 180_000 };
const pick = (all, prefix) => Object.fromEntries(Object.entries(all).filter(([name]) => name.startsWith(prefix)));

// 화면을 찍는 실행은 한 번만 하고, 아래 시험들이 나눠 본다 (봇을 띄우는 횟수를 줄인다)
let screens = null;
const getScreens = () => (screens ??= recordScreens());

// ── (가) 환경변수 이름 ──────────────────────────────────
test("환경변수 이름 고정: Claude에게 넘어가는 이름과 빠지는 이름", needsFake, async () => {
  const got = await recordEnvNames({ fake: FAKE });
  const one = got["환경변수 이름/오너 실행"];
  assert.ok(one, "경우 이름");
  // 지금은 네 개만 빠진다: 봇 토큰, 잠금 비밀값, API 키 두 가지
  assert.deepEqual(one.dropped, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "DISCORD_BOT_TOKEN", "TOTP_SECRET"]);
  assert.deepEqual(one.extra, [], "시험이 준 적 없는 이름이 Claude에게 넘어갔다");
  for (const name of ["CLAUDE_CODE_OAUTH_TOKEN", "PATH", "HOME", "OPX_GOLDEN_UNKNOWN_NAME", "WORKING_DIR"]) assert.ok(one.kept.includes(name), `넘어가야 하는 이름: ${name}`);
  sameAsGolden(got, golden);
});

// ── (나) 표준 입력 ──────────────────────────────────────
const fingerprint = (text) => {
  const bytes = Buffer.from(text, "utf8");
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
};

test("표준 입력 고정: 요청 글이 표준 입력으로만 가고, 한 글자도 바뀌지 않고 도착한다", needsFake, async () => {
  for (const ch of ['"', "'", "\\", "\n", "%", "&", "한글", NEEDLE]) assert.ok(TRICKY_REQUEST.includes(ch), `요청 글에 들어 있어야 하는 글자: ${JSON.stringify(ch)}`);
  const got = await recordStdin({ fake: FAKE });
  // 결과만 받는 방식: 요청 글 그대로
  const plain = got["표준 입력/결과만 받는 방식"];
  assert.deepEqual(plain.stdin, fingerprint(TRICKY_REQUEST), "표준 입력으로 받은 글이 요청 글과 다르다");
  // 진행 표시 방식: 요청 글을 담은 JSON 한 줄
  const stream = got["표준 입력/진행 표시 방식"];
  assert.deepEqual(stream.stdin, fingerprint(`${JSON.stringify({ type: "user", message: { role: "user", content: TRICKY_REQUEST } })}\n`));
  // 요청 글의 표식은 표준 입력에만 있고, 인자와 환경변수 어디에도 없다
  for (const one of [plain, stream]) assert.deepEqual(one.needle, { argv: false, env: [], stdin: true });
  sameAsGolden(got, golden);
});

// ── (다) 화면 ───────────────────────────────────────────
test("화면 고정: !상태 · !보안 · !도움말 · 예약 목록", noFakeNeeded, async () => {
  const got = pick(await getScreens(), "화면/!");
  assert.deepEqual(Object.keys(got).sort(), ["화면/!도움말", "화면/!보안", "화면/!상태", "화면/!예약 (추가)", "화면/!예약 목록 (둘)", "화면/!예약 목록 (없음)"]);
  sameAsGolden(got, golden);
});

test("화면 고정: !보안의 .env 권한 줄 (운영체제마다 일부러 다른 줄)", noFakeNeeded, async () => {
  const got = await recordEnvFileCard();
  const name = process.platform === "win32" ? "화면/!보안 (.env 있음 · 윈도우)" : "화면/!보안 (.env 있음 · 리눅스·macOS)";
  assert.deepEqual(Object.keys(got), [name]);
  sameAsGolden(got, golden);
});

test("화면 고정: 진행 카드 (정해진 단계 순서)", noFakeNeeded, async () => {
  const got = pick(await getScreens(), "화면/진행 카드");
  assert.deepEqual(Object.keys(got).sort(), ["화면/진행 카드 (리뷰어)", "화면/진행 카드 (오너)", "화면/진행 카드 (중재자)"]);
  sameAsGolden(got, golden);
});

test("화면 고정: 승인 요청 문구", noFakeNeeded, async () => {
  const got = pick(await getScreens(), "화면/승인 요청");
  assert.deepEqual(Object.keys(got), ["화면/승인 요청"]);
  sameAsGolden(got, golden);
});

test("화면 고정: 검토 결과 카드 (모든 결과 코드)", noFakeNeeded, async () => {
  const got = pick(await getScreens(), "화면/검토 결과");
  assert.deepEqual(Object.keys(got), ["화면/검토 결과"]);
  assert.deepEqual(Object.keys(got["화면/검토 결과"].결과).sort(), [...OUTCOME_CODES].sort());
  assert.equal(OUTCOME_CODES.length, 13);
  sameAsGolden(got, golden);
});

// ── (라) 실패 문구 일곱 가지 ────────────────────────────
test("실패 문구 고정: 시간 초과 · 하루 한도", needsFake, async () => {
  const got = await recordTimeoutAndLimit({ fake: FAKE });
  assert.deepEqual(Object.keys(got).sort(), ["실패 문구/시간 초과", "실패 문구/하루 한도"]);
  sameAsGolden(got, golden);
});

test("실패 문구 고정: 중단 · 최대 턴 · 결과 없음 · 실행 실패 · 오류로 끝난 결과", needsFake, async () => {
  const got = await recordFailures({ fake: FAKE });
  assert.deepEqual(Object.keys(got).sort(), ["실패 문구/결과 없음", "실패 문구/실행 실패", "실패 문구/오류로 끝난 결과", "실패 문구/중단", "실패 문구/최대 턴"]);
  sameAsGolden(got, golden);
});

test("동작 기준 파일: 정해진 경우가 빠짐없이 있고, 모르는 경우가 없다", () => {
  const names = Object.keys(golden.cases).sort();
  const known = [...new Set([...behaviorCaseNames("win32"), ...behaviorCaseNames("linux")])].sort();
  assert.deepEqual(names, known);
  for (const name of behaviorCaseNames()) assert.ok(Object.hasOwn(golden.cases, name), `기준 파일에 없는 경우: ${name}`);
  assert.equal(names.filter((n) => n.startsWith("실패 문구/")).length, 7, "실패 문구는 일곱 가지");
});

// ── 표준 입력을 닫는 때 · 모든 역할의 환경변수 이름 ─────
import { ROLES, ROLE_ENV_CASES, STDIN_CLOSE_CASES, recordRoleEnvNames, recordStdinClose } from "../tools/argv-case.mjs";

test("표준 입력 고정: 진행 표시 방식에서는 첫 줄 뒤에 아무것도 더 보내지 않고, 결과가 나오면 닫는다", needsFake, async () => {
  const got = await recordStdinClose({ fake: FAKE });
  assert.deepEqual(Object.keys(got).sort(), [...STDIN_CLOSE_CASES].sort());
  for (const [name, one] of Object.entries(got)) {
    assert.deepEqual(one, { "결과 전에 더 받은 바이트": 0, "결과 전에 닫힘": false, "결과 뒤에 더 받은 바이트": 0, "결과 뒤에 닫힘": true }, name);
  }
  sameAsGolden(got, golden);
});

test("환경변수 이름 고정: 여섯 역할의 모든 호출에서 비밀값 네 개가 빠지고, 봇이 더하는 이름은 읽기 전용 역할의 '기억 끄기'뿐이다", needsFake, async () => {
  const got = await recordRoleEnvNames({ fake: FAKE });
  assert.deepEqual(Object.keys(got).sort(), [...ROLE_ENV_CASES].sort());
  const calls = Object.values(got).flatMap((one) => one.calls);
  assert.deepEqual([...new Set(calls.map((c) => c.role))].sort(), [...ROLES].sort());
  for (const c of calls) {
    assert.deepEqual(c.dropped, ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "DISCORD_BOT_TOKEN", "TOTP_SECRET"], c.role);
    const readonly = ["리뷰어", "중재자", "최종 수정 확인"].includes(c.role);
    assert.deepEqual(c.extra, readonly ? ["CLAUDE_CODE_DISABLE_AUTO_MEMORY"] : [], c.role);
  }
  sameAsGolden(got, golden);
});
