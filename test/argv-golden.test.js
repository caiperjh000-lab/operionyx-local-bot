// 지금 동작 고정 시험 (1) — Claude 실행 인자와 명령어 목록.
// 봇이 Claude를 띄울 때 넘기는 인자를 여섯 역할(오너 · 예약 · 요약 · 리뷰어 · 중재자 · 최종 수정 확인)과
// 설정 조합마다 기준 파일(test/fixtures/argv-golden.json)과 순서까지 그대로 비교한다. 표준 입력은 길이와 지문을 비교한다.
// 슬래시 명령 목록과 한국어 명령 별칭도 같이 본다.
// 기준 파일은 main의 2b9c570(PR #6~#10까지 합쳐진 봇) 동작을 찍은 것이다 (처음 기준은 6576fda). 기능 스위치를 켜지 않았는데 여기가 달라지면 이 시험이 실패한다.
// 봇은 시험마다 따로 띄운 프로세스에서 돌린다 (tools/argv-case.mjs). 실제 Claude와 디스코드는 쓰지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";
import {
  ARGV_COLUMNS, ROLES, argvCaseNames, findGit, readGolden, recordArgvColumn, recordCommands, recordGitReview, sameAsGolden, textRefs, textsOf,
} from "../tools/argv-case.mjs";

const golden = readGolden("argv-golden.json");
const FAKE = process.env.FAKE_SCRIPT_BIN || fakeClaudeBin();
const gitExe = findGit();
const noFake = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
const needsFake = { skip: noFake, timeout: 180_000 };
const needsFakeAndGit = { skip: noFake || (gitExe ? false : "git이 없음"), timeout: 180_000 };
const win = process.platform === "win32";

// 한 열(설정 조합)을 돌려 기준 파일과 비교한다. 그 열에서 여섯 역할이 모두 나왔는지도 본다.
async function column(name) {
  const got = await recordArgvColumn(name, { fake: FAKE, texts: textsOf(golden) });
  sameAsGolden(got, golden);
  const roles = new Set(Object.values(got).flatMap((c) => (c.calls || []).map((call) => call.role)));
  assert.deepEqual([...roles].sort(), [...ROLES].sort(), `${name}: 여섯 역할이 모두 실행돼야 한다`);
  return got;
}

test("인자 고정: 기본 설정 (여섯 역할)", needsFake, async () => {
  await column("기본");
});

test("인자 고정: 진행 표시 있음 (여섯 역할)", needsFake, async () => {
  await column("진행 표시 있음");
});

test("인자 고정: 채팅 승인 켬 (여섯 역할)", needsFake, async () => {
  await column("채팅 승인 켬");
});

test("인자 고정: 이어가는 대화 (여섯 역할)", needsFake, async () => {
  await column("이어가는 대화");
});

test("인자 고정: 도구 최소화 끔 (여섯 역할)", needsFake, async () => {
  await column("도구 최소화 끔");
});

test("인자 고정: 모델 지정 (여섯 역할)", needsFake, async () => {
  await column("모델 지정");
});

test("인자 고정: 추가 옵션 (여섯 역할)", needsFake, async () => {
  await column("추가 옵션");
});

// 윈도우에서는 봇이 켜지기 전에 끝나므로 가짜 Claude가 없어도 확인할 수 있다
test("인자 고정: 샌드박스 켬 (리눅스·macOS는 여섯 역할, 윈도우는 켜지지 않고 까닭을 알린다)", { skip: win ? false : noFake, timeout: 180_000 }, async () => {
  if (!win) return void (await column("샌드박스 켬"));
  const got = await recordArgvColumn("샌드박스 켬", { fake: FAKE || "", texts: textsOf(golden) });
  assert.deepEqual(Object.keys(got), ["샌드박스 켬/시작 거부 (윈도우)"]);
  sameAsGolden(got, golden);
});

test("인자 고정: git 작업 폴더에서의 검토 흐름 (변경 내역이 지시문에 실린다)", needsFakeAndGit, async () => {
  const got = await recordGitReview({ fake: FAKE, gitExe, texts: textsOf(golden) });
  assert.deepEqual(Object.keys(got), ["git 작업 폴더/review"]);
  sameAsGolden(got, golden);
});

test("명령어 고정: 슬래시 명령 목록과 한국어 명령 별칭", { timeout: 120_000 }, async () => {
  const got = await recordCommands();
  assert.ok(Object.keys(got).length >= 3);
  sameAsGolden(got, golden);
});

test("인자 기준 파일: 정해진 경우가 빠짐없이 있고, 모르는 경우가 없다", () => {
  const names = Object.keys(golden.cases).filter((n) => !n.startsWith("글/")).sort();
  const known = [...new Set([...argvCaseNames("win32"), ...argvCaseNames("linux")])].sort();
  assert.deepEqual(names, known);
  // 이 운영체제에서 비교하는 경우는 모두 기준 파일에 있다
  for (const name of argvCaseNames()) assert.ok(Object.hasOwn(golden.cases, name), `기준 파일에 없는 경우: ${name}`);
  // 열마다 네 가지 일(오너 작업 · 예약 · 요약 · 검토 흐름)이 모두 있다
  for (const col of ARGV_COLUMNS) assert.equal(col.cases.length, 4, col.name);
});

test("인자 기준 파일: 긴 글 표는 빠짐없이 쓰이고, 경우가 가리키는 글은 모두 표에 있다", () => {
  const table = Object.keys(golden.cases).filter((n) => n.startsWith("글/")).sort();
  const used = [...new Set(Object.entries(golden.cases).filter(([n]) => !n.startsWith("글/")).flatMap(([, v]) => textRefs(v)))].sort();
  assert.deepEqual(used, table);
  for (const name of table) {
    const lines = golden.cases[name];
    assert.ok(Array.isArray(lines) && lines.length > 0 && lines.every((l) => typeof l === "string"), `${name}: 줄 목록이어야 한다`);
  }
});

// ── 검토 흐름의 갈래와 이어지는 요청 (지시문의 내용은 표준 입력의 지문으로 견준다) ──
import { FLOW_CASES, recordFlow } from "../tools/argv-case.mjs";

// 갈래 하나를 돌려 기준 파일과 비교한다. roles: 정해진 순서로 불려야 하는 역할 (다른 갈래로 빠졌으면 여기서 걸린다)
async function flow(name, roles) {
  assert.ok(FLOW_CASES.includes(name), name);
  const got = await recordFlow(name, { fake: FAKE, gitExe, texts: textsOf(golden) });
  assert.deepEqual(got[name].calls.map((c) => c.role), roles);
  sameAsGolden(got, golden);
}

test("갈래 고정: 오너가 반박하면 리뷰어가 답하고, 그래도 갈리면 중재하고, 덜 고쳤으면 다시 고치게 한다", needsFakeAndGit, async () => {
  await flow("검토 갈래/반박과 다시 고치기", ["오너", "리뷰어", "오너", "리뷰어", "오너", "중재자", "오너", "최종 수정 확인", "오너", "최종 수정 확인"]);
});

test("갈래 고정: 파일을 바꾸지 않은 요청은 답변을 검토하고, 고칠 때 답변 전체를 다시 쓰게 한다", needsFakeAndGit, async () => {
  await flow("검토 갈래/결과물이 답변뿐", ["오너", "리뷰어", "오너", "리뷰어"]);
});

test("이어지는 요청 고정: 중재로 끝난 검토의 판정을 다음 요청 앞에 붙인다 (ACCEPT · ESCALATE)", needsFake, async () => {
  await flow("이어지는 요청/중재 ACCEPT 뒤", ["오너"]);
  await flow("이어지는 요청/중재 ESCALATE 뒤", ["오너"]);
});

test("이어지는 요청 고정: !요약 뒤의 첫 요청 앞에 이전 대화 요약을 붙인다", needsFake, async () => {
  await flow("이어지는 요청/!요약 뒤", ["오너"]);
});

test("갈래 고정: 새 대화로 도는 예약 검토는 고칠 때마다 원래 요청을 함께 넘긴다", needsFake, async () => {
  await flow("예약 검토/새 대화", ["오너", "리뷰어", "오너", "리뷰어", "중재자", "오너", "최종 수정 확인"]);
});

test("인자 고정: 셸 명령 허용 (여섯 역할, --allowedTools)", needsFake, async () => {
  const got = await column("셸 명령 허용");
  // 허용한 명령은 파일을 고치는 역할에만 넘어가고, 읽기 전용 역할에는 넘어가지 않는다
  for (const { role, argv } of Object.values(got).flatMap((c) => c.calls)) {
    const at = argv.indexOf("--allowedTools");
    const readonly = ["리뷰어", "중재자", "최종 수정 확인"].includes(role);
    assert.equal(at < 0 ? null : argv[at + 1], readonly ? null : "Bash(npm test),Bash(git status *)", role);
  }
});

// ── 다시 찍을 때 긴 글의 이름 ──────────────────────────
// 내용만 바뀐 글에 새 번호를 붙이면 옛 이름이 사라져, 이유를 모두 적어도 지킴이를 통과할 수 없다.
import { nameLongTexts } from "../tools/argv-case.mjs";
import { goldenChanges } from "../tools/check-fixtures.mjs";

const longText = (word) => `${word} `.repeat(60).trim();
const guided = (text, ...before) => ({ calls: [{ role: "오너", argv: ["-p", ...before, "--append-system-prompt", text] }] });
// 경우를 다시 찍은 뒤의 { 경우, 글 표 }. again: 이번에 찍은 경우 (나머지는 다른 운영체제에서만 돌아 있던 값을 둔 것)
function rerecord(old, again) {
  const texts = textsOf({ cases: old });
  const cases = structuredClone({ ...Object.fromEntries(Object.entries(old).filter(([name]) => !name.startsWith("글/"))), ...again });
  Object.assign(cases, nameLongTexts(cases, texts, { old, fresh: Object.keys(again) }));
  return cases;
}

test("다시 찍기: 내용만 바뀐 긴 글은 옛 이름을 이어 써서, 달라진 것은 있어도 사라진 경우가 없다", () => {
  const ref = (n) => ({ 글: `보고 지침 ${n}` });
  const old = { "가/work": guided(ref(3)), "나/work": guided(ref(4)), "리눅스/work": guided(ref(3)), "글/보고 지침 3": [longText("셋")], "글/보고 지침 4": [longText("넷")] };
  const got = rerecord(old, { "가/work": guided(longText("새 셋"), "--새-옵션"), "나/work": guided(longText("새 넷")) });
  assert.deepEqual(got, {
    "가/work": guided(ref(3), "--새-옵션"),
    "나/work": guided(ref(4)),
    "리눅스/work": guided(ref(3)), // 이 컴퓨터에서 찍지 못한 경우도 같은 글을 가리킨다 (맞는지는 그 운영체제의 시험이 본다)
    "글/보고 지침 3": [longText("새 셋")],
    "글/보고 지침 4": [longText("새 넷")],
  });
  const file = (cases) => JSON.stringify({ about: [], cases });
  assert.deepEqual(goldenChanges(file(old), file(got)), { removed: [], changed: ["가/work", "글/보고 지침 3", "글/보고 지침 4"] });
});

test("다시 찍기: 옛 글이 아직 쓰이면 있던 이름의 뜻을 바꾸지 않고, 둘로 갈라졌으면 하나만 옛 이름을 잇는다", () => {
  const ref = (n) => ({ 글: `보고 지침 ${n}` });
  const old = { "가/work": guided(ref(1)), "나/work": guided(ref(1)), "글/보고 지침 1": [longText("하나")] };
  // 한쪽만 바뀜: 옛 글은 나/work가 아직 쓴다
  assert.deepEqual(rerecord(old, { "가/work": guided(longText("새 글")), "나/work": guided(ref(1)) }), {
    "가/work": guided(ref(2)),
    "나/work": guided(ref(1)),
    "글/보고 지침 1": [longText("하나")],
    "글/보고 지침 2": [longText("새 글")],
  });
  // 둘로 갈라짐: 하나가 옛 이름을 잇는다
  const split = { "가/work": guided(longText("갈래 가")), "나/work": guided(longText("갈래 나")) };
  assert.deepEqual(rerecord(old, split), { "가/work": guided(ref(1)), "나/work": guided(ref(2)), "글/보고 지침 1": [longText("갈래 가")], "글/보고 지침 2": [longText("갈래 나")] });
  // 찍지 못한 경우가 옛 글을 가리키면, 어느 쪽인지 알 수 없으므로 옛 글을 그대로 둔다
  const got = rerecord({ ...old, "리눅스/work": guided(ref(1)) }, split);
  assert.deepEqual(got["글/보고 지침 1"], [longText("하나")]);
  assert.deepEqual([got["가/work"], got["나/work"], got["리눅스/work"]], [guided(ref(2)), guided(ref(3)), guided(ref(1))]);
  // 바뀐 것이 없으면 그대로다
  assert.deepEqual(rerecord(old, { "가/work": guided(ref(1)), "나/work": guided(ref(1)) }), old);
});

test("다시 찍기: 역할의 순서가 바뀌거나 글이 갈라지면서 합쳐져도, 이을 수 있는 이름은 모두 잇는다", () => {
  const ref = (n) => ({ 글: `보고 지침 ${n}` });
  const call = (role, text) => ({ role, argv: ["--append-system-prompt", text] });
  const table = { "글/보고 지침 1": [longText("하나")], "글/보고 지침 2": [longText("둘")] };
  // 순서가 아니라 역할을 따라 잇는다
  const swapped = rerecord(
    { "가/review": { calls: [call("오너", ref(1)), call("리뷰어", ref(2))] }, ...table },
    { "가/review": { calls: [call("리뷰어", longText("새 둘")), call("오너", longText("새 하나"))] } },
  );
  assert.deepEqual([swapped["글/보고 지침 1"], swapped["글/보고 지침 2"]], [[longText("새 하나")], [longText("새 둘")]]);
  // 1은 X와 Y로 갈라지고 2는 X로 합쳐졌다: 1이 X를 먼저 차지하면 2가 사라진다
  const mixed = rerecord(
    { "가/work": guided(ref(1)), "나/work": guided(ref(1)), "다/work": guided(ref(2)), ...table },
    { "가/work": guided(longText("글 X")), "나/work": guided(longText("글 Y")), "다/work": guided(longText("글 X")) },
  );
  assert.deepEqual([mixed["글/보고 지침 1"], mixed["글/보고 지침 2"]], [[longText("글 Y")], [longText("글 X")]]);
  assert.deepEqual([mixed["가/work"], mixed["나/work"], mixed["다/work"]], [guided(ref(2)), guided(ref(1)), guided(ref(2))]);
});
