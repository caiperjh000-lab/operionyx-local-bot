// 오너 → 리뷰어 → 중재자 흐름 시험: 대본대로 답하는 가짜 Claude(tools/fake-claude-script.cjs)로
// 봇의 실제 처리 과정(handleMessage)을 처음부터 끝까지 돌린다. Claude 사용량이 들지 않고 결과가 매번 같다.
// 중재를 부르는 네 가지 조건(진전 없음 · 반박 되풀이 · 되돌아감 · 안전 상한)과 판정 세 가지(ACCEPT · FIX · ESCALATE)를 모두 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = process.env.FAKE_SCRIPT_BIN || fakeClaudeBin();
const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = !FAKE ? "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)" : !hasGit ? "git이 없음" : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-flow-"));
const ws = path.join(tmp, "ws");
const fakeState = path.join(tmp, "fake");
const scriptFile = path.join(tmp, "script.json");
fs.mkdirSync(ws);
fs.mkdirSync(fakeState);

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_SCRIPT: scriptFile,
  FAKE_STATE: fakeState,
  REVIEW_MODE: "command",
  REVIEW_ROUNDS: "3",
  REVIEW_TOOLS: "Read,Glob,Grep",
  ARBITER_MODE: "on",
  ARBITER_WHEN: "no_progress,rebuttal,loop",
  ARBITER_TOOLS: "Read,Glob,Grep",
  VERIFY_FINAL_FIX: "true",
  FINAL_FIX_ROUNDS: "3",
  PERSONAS: "true",
  PROGRESS: "false",
  PROGRESS_REPORT_SEC: "0",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "0",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)

const git = (...a) => execFileSync("git", a, { cwd: ws, stdio: "pipe" });
if (!skip) {
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  fs.writeFileSync(path.join(ws, "calc.js"), "export const add = (a, b) => a - b;\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
}
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const CR = "add가 아직 틀렸어요.\nVERDICT: CHANGES_REQUESTED";
const CR_YES = "일부 고쳐졌지만 남은 문제가 있어요.\nPROGRESS: YES\nVERDICT: CHANGES_REQUESTED";
const CR_NO = "앞선 지적이 하나도 해결되지 않았어요.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED";
const v = (n) => ({ "calc.js": `export const add = (a, b) => a + b; // v${n}\n` });

let seq = 0;
/**
 * 대본을 넣고 '!review' 요청을 보낸 뒤, 올라온 글과 Claude 호출 기록을 돌려준다.
 * onPost({ who, t, cid })는 글이 하나 올라올 때마다 불린다 (작업 도중에 끼어드는 시험에 쓴다).
 */
async function run(script, { text = "!review calc.js의 add 고쳐줘", cid = `flow-${++seq}`, onPost } = {}) {
  git("checkout", "-q", "--", ".");
  git("clean", "-qfd");
  for (const f of fs.readdirSync(fakeState)) fs.rmSync(path.join(fakeState, f));
  fs.writeFileSync(scriptFile, JSON.stringify(script));
  const posts = [];
  const add = async (who, t) => {
    posts.push({ who, t: String(t) });
    await onPost?.({ who, t: String(t), cid });
  };
  const push = (who) => (t) => add(who, t);
  await bot.handleMessage({
    text,
    channelId: cid,
    authorId: "1",
    attachments: [],
    reply: push("bot"),
    send: push("bot"),
    typing: () => () => {},
    sendAs: async (who, t) => (await add(who, t), true),
  });
  const callsFile = path.join(fakeState, "calls.jsonl");
  const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  return { posts, calls, roles: calls.map((c) => c.role), all: posts.map((p) => p.t).join("\n") };
}
const by = (r, who) => r.posts.filter((p) => p.who === who).map((p) => p.t).join("\n");

test("리뷰어가 승인하면 중재 없이 끝난다", { skip }, async () => {
  const r = await run({ owner: [{ text: "고쳤어요", write: v(1) }], review: [{ text: "좋아요.\nVERDICT: APPROVED" }] });
  assert.deepEqual(r.roles, ["owner", "review"]);
  assert.match(r.all, /리뷰어가 승인했어요/);
  assert.match(by(r, "owner"), /오너 작업 결과/, "오너 이름으로 올라옴");
  assert.match(by(r, "reviewer"), /리뷰어 검토 1차 · ✅ 승인/, "리뷰어 이름으로, 판정은 한국어로 올라옴");
  assert.doesNotMatch(r.all, /VERDICT:|RULING:|PROGRESS:|CHECK:/, "봇이 읽는 판정 줄은 사람에게 보여주지 않음");
  // 결과 보고는 임베드 없이 강조 글: 제목은 굵게, 횟수·시간은 꼬리말(작은 글)로
  assert.match(r.all, /\*\*✅ 작업 완료\*\*/);
  assert.match(r.all, /리뷰어가 승인했어요/);
});

test("진전 없음 → 중재자 ACCEPT", { skip }, async () => {
  const r = await run({
    owner: [{ text: "고쳤어요", write: v(1) }, { text: "다시 고쳤어요", write: v(2) }],
    review: [{ text: CR }, { text: CR_NO }],
    arbiter: [{ text: "오너가 맞아요.\nRULING: ACCEPT" }],
  });
  assert.deepEqual(r.roles, ["owner", "review", "owner", "review", "arbiter"]);
  assert.match(by(r, "arbiter"), /중재 · 오너 작업 확정\*\*\n\*\*중재를 부른 이유\*\* .*진전 없음/, "중재자 이름으로 판정이 올라옴");
  assert.match(by(r, "reviewer"), /리뷰어 검토 2차 · ✏️ 수정 요청/);
  assert.match(r.all, /중재자가 오너의 작업을 그대로 확정했어요/);
});

test("반박 되풀이 → 중재자 FIX → 최종 수정 확인 DONE", { skip }, async () => {
  const r = await run({
    owner: [{ text: "고쳤어요", write: v(1) }, { text: "지적이 틀렸어요 (반박)" }, { text: "여전히 동의하지 않아요" }, { text: "판정대로 고쳤어요", write: v(2) }],
    review: [{ text: CR }, { text: "반박을 받아들이지 않아요.\nVERDICT: CHANGES_REQUESTED" }],
    arbiter: [{ text: "1. add를 덧셈으로\nRULING: FIX" }],
    verify: [{ text: "1. 반영됨\nCHECK: DONE" }],
  });
  assert.deepEqual(r.roles, ["owner", "review", "owner", "review", "owner", "arbiter", "owner", "verify"]);
  assert.match(r.all, /오너 반박 1차 \(파일 변경 없음\)/);
  assert.match(r.all, /리뷰어 답변 2차 \(오너의 반박에 대해\)/);
  assert.match(by(r, "arbiter"), /중재 · 수정 지시\*\*\n\*\*중재를 부른 이유\*\* .*반박/);
  assert.match(by(r, "arbiter"), /최종 수정 확인 · 반영됨/);
  assert.match(r.all, /중재 판정대로 고쳐진 것을 확인했어요/);
});

test("되돌아감 → 중재자 ESCALATE (사람에게 넘김)", { skip }, async () => {
  const A = { "calc.js": "export const add = (a, b) => a + b; // A\n" };
  const B = { "calc.js": "export const add = (a, b) => b + a; // B\n" };
  const r = await run({
    owner: [{ text: "A로 고쳤어요", write: A }, { text: "B로 바꿨어요", write: B }, { text: "다시 A로", write: A }],
    review: [{ text: CR }, { text: CR_YES }],
    arbiter: [{ text: "요구사항이 모호해요.\nRULING: ESCALATE" }],
  });
  assert.deepEqual(r.roles, ["owner", "review", "owner", "review", "owner", "arbiter"]);
  assert.match(by(r, "arbiter"), /중재 · 사람이 결정\*\*\n\*\*중재를 부른 이유\*\* .*되돌아감/);
  assert.match(r.all, /작업 미완료 · 결정이 필요해요/);
});

test("안전 상한(REVIEW_ROUNDS=3) → 중재", { skip }, async () => {
  const r = await run({
    owner: [1, 2, 3, 4].map((n) => ({ text: `수정 ${n}`, write: v(n) })),
    review: [{ text: CR_YES }],
    arbiter: [{ text: "충분해요.\nRULING: ACCEPT" }],
  });
  assert.deepEqual(r.roles, ["owner", "review", "owner", "review", "owner", "review", "owner", "review", "arbiter"]);
  assert.match(by(r, "arbiter"), /중재를 부른 이유\*\* .*안전 상한/);
  assert.match(r.all, /그대로 확정했어요/);
});

test("FIX 뒤 빠진 항목이 있으면 다시 고치게 하고, 반영되면 완료", { skip }, async () => {
  const r = await run({
    owner: [1, 2, 3, 4].map((n) => ({ text: `수정 ${n}`, write: v(n) })),
    review: [{ text: CR }, { text: CR_NO }],
    arbiter: [{ text: "1. add\n2. 주석\nRULING: FIX" }],
    verify: [{ text: "1. 반영됨\n2. 반영 안 됨\nCHECK: NOT_DONE" }, { text: "모두 반영됨\nCHECK: DONE" }],
  });
  assert.deepEqual(r.roles, ["owner", "review", "owner", "review", "arbiter", "owner", "verify", "owner", "verify"]);
  assert.match(r.all, /최종 수정 확인/);
  assert.match(r.all, /중재 판정대로 고쳐진 것을 확인했어요/);
});

test("중재자가 판정 형식을 지키지 않으면 미완료로 알린다", { skip }, async () => {
  const r = await run({
    owner: [{ text: "고쳤어요", write: v(1) }, { text: "다시", write: v(2) }],
    review: [{ text: CR }, { text: CR_NO }],
    arbiter: [{ text: "음… 잘 모르겠어요." }],
  });
  assert.equal(r.roles.at(-1), "arbiter");
  assert.match(r.all, /중재자가 판정을 내리지 못했어요/);
});

test("단계 사이에 중단하면 다음 단계로 넘어가지 않는다", { skip }, async () => {
  const script = {
    owner: [{ text: "고쳤어요", write: v(1) }, { text: "다시 고쳤어요", write: v(2) }],
    review: [{ text: CR }, { text: "좋아요.\nVERDICT: APPROVED" }],
  };
  const cid = "flow-stop-between";
  let stopped = null;
  const r = await run(script, {
    cid,
    // 리뷰어의 수정 요청이 올라온 때 = 리뷰어는 끝났고 오너는 아직 고치기 시작하지 않은 때 (돌고 있는 Claude가 없다).
    // 예전에는 이때 !중단이나 [중단] 버튼을 누르면 "실행 중인 작업이 없어요"라고만 하고 검토가 끝까지 돌았다.
    onPost: async ({ who, t }) => {
      if (who === "reviewer" && /수정 요청/.test(t)) stopped = await bot.cancelRun(cid);
    },
  });
  assert.equal(stopped, true, "돌고 있는 Claude가 없어도 중단을 받아 준다");
  assert.deepEqual(r.roles, ["owner", "review"], "오너의 다음 작업을 시작하지 않음");
  assert.match(r.all, /\*\*🛑 작업 중단\*\*/);
  assert.doesNotMatch(r.all, /작업 완료/);
  assert.equal(bot.cancelled.has(cid), false, "중단 표시는 그 작업에서 끝난다");

  // 같은 채널의 다음 작업은 평소처럼 돈다
  const next = await run({ owner: [{ text: "고쳤어요", write: v(3) }], review: [{ text: "좋아요.\nVERDICT: APPROVED" }] }, { cid });
  assert.deepEqual(next.roles, ["owner", "review"]);
  assert.match(next.all, /리뷰어가 승인했어요/);

  // 작업이 없는 채널에서는 예전처럼 "멈출 작업이 없음"
  assert.equal(await bot.cancelRun("flow-idle"), false);
  assert.equal(bot.cancelled.has("flow-idle"), false);
});

test("봇을 끄는 중에는 Claude를 새로 띄우지 않는다", { skip }, async () => {
  // 끌 때 하던 작업을 멈추면, 같은 채널에서 차례를 기다리던 작업이 곧바로 시작된다.
  // 봇은 곧 꺼지므로 그렇게 시작된 Claude는 주인 없이 남아 계속 돈다 (리눅스) — 그래서 끄는 중에는 띄우지 않는다.
  const script = { owner: [{ text: "고쳤어요", write: v(1) }], review: [{ text: "좋아요.\nVERDICT: APPROVED" }] };
  bot.setStopping(true);
  try {
    const review = await run(script);
    assert.deepEqual(review.roles, [], "검토 작업: Claude를 한 번도 띄우지 않음");
    assert.match(review.all, /\*\*🛑 작업 중단\*\*/);
    const plain = await run(script, { text: "calc.js 설명해줘" });
    assert.deepEqual(plain.roles, [], "보통 작업도 마찬가지");
    assert.match(plain.all, /🛑 중단됨/);
  } finally {
    bot.setStopping(false);
  }
  const after = await run(script);
  assert.deepEqual(after.roles, ["owner", "review"], "끄는 중이 아니면 평소처럼 돈다");
});

test("리뷰어·중재자는 읽기 도구만 받고, 승인 없이 거부(dontAsk)로 돈다", { skip }, async () => {
  const r = await run({
    owner: [{ text: "고쳤어요", write: v(1) }, { text: "다시", write: v(2) }, { text: "판정대로", write: v(3) }],
    review: [{ text: CR }, { text: CR_NO }],
    arbiter: [{ text: "1. x\nRULING: FIX" }],
    verify: [{ text: "CHECK: DONE" }],
  });
  const ro = r.calls.filter((c) => c.role !== "owner");
  assert.deepEqual([...new Set(ro.map((c) => c.role))].sort(), ["arbiter", "review", "verify"]);
  for (const c of ro) {
    assert.equal(c.tools, "Read,Glob,Grep", `${c.role}: 불러오는 도구`);
    assert.equal(c.mode, "dontAsk", `${c.role}: 승인 모드`);
    assert.match(c.denied || "", /Edit/, `${c.role}: 쓰기 도구 금지 규칙`);
  }
});
