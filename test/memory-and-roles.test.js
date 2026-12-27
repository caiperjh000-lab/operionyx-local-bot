// 대화 기억(요약·메모·저장 파일)과 역할(오너·리뷰어·중재자) 사이에 넘기는 내용이 빠지거나 뒤바뀌지 않는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = !FAKE ? "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)" : !hasGit ? "git이 없음" : false;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-memory-"));
const ws = path.join(tmp, "ws");
const state = path.join(tmp, "state");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
const inputFile = path.join(tmp, "input.jsonl");
const goFile = path.join(tmp, "go");
fs.mkdirSync(ws);

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: state,
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  FAKE_INPUT: inputFile,
  FAKE_GO: goFile,
  REVIEW_MODE: "command",
  REVIEW_ROUNDS: "3",
  ARBITER_MODE: "on",
  ARBITER_WHEN: "no_progress,rebuttal,loop",
  VERIFY_FINAL_FIX: "true",
  PERSONAS: "true",
  PROGRESS: "false",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "1000",
  COMPACT_AFTER_RUNS: "3",
  COMPACT_AFTER_TOKENS: "0",
  CONTEXT_WINDOW: "200000",
  SCHEDULE_NEW_SESSION: "false",
  CONTEXT_WARN_PCT: "70",
  ATTACH_KEEP_HOURS: "24",
  REDACT_SECRETS: "true",
  DENY_RULES: "Read(./private/**)",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)

const write = (name, text) => {
  fs.mkdirSync(path.dirname(path.join(ws, name)), { recursive: true });
  fs.writeFileSync(path.join(ws, name), text);
};
if (!skip) {
  const git = (...a) => execFileSync("git", a, { cwd: ws, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  for (const f of ["calc.js", ".env", "sub/.env.local", "private/memo.txt"]) write(f, "처음\n");
  git("add", "-A", "-f");
  git("commit", "-q", "-m", "init");
}
// 저장하다 끊겨 깨진 대화 기록이 있는 채로 봇을 켠다
const BROKEN = '{"ch": {"id": "old", "carry": "파란고래';
fs.mkdirSync(state);
fs.writeFileSync(path.join(state, "sessions.json"), BROKEN);
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const say = (text, more = {}) => ({ out: [{ type: "result", subtype: "success", is_error: false, result: text, session_id: "s", num_turns: 1, usage: {}, ...more }] });
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

let seq = 0;
async function ask(text, steps, { cid = `memory-${++seq}`, attachments = [], keep = false } = {}) {
  if (!keep) for (const f of [callsFile, inputFile, goFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const posts = [];
  const cards = [];
  const push = async (t) => {
    posts.push(String(t));
    cards.push(t);
  };
  await bot.handleMessage({ text, channelId: cid, authorId: "1", attachments, reply: push, send: push, typing: () => () => {} });
  return { posts, cards, all: posts.join("\n"), inputs: lines(inputFile) };
}
const CR = "틀렸어요.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED";
const OK = "좋아요.\nVERDICT: APPROVED";

const failed = { ...say("한도에 걸렸어요", { is_error: true, num_turns: 0 }), exit: 1 };
const gone = (id) => ({ stderr: `No conversation found with session ID: ${id}`, exit: 1 });
const lastDay = () => Object.values(bot.usage).at(-1);

test("기억: 깨진 대화 기록은 덮어쓰지 않고 따로 남겨 둔다", { skip }, async () => {
  await ask("안녕", [say("네")]); // 새 기록을 저장한다
  const kept = fs.readdirSync(state).filter((f) => f.startsWith("sessions.json.broken-"));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(state, kept[0]), "utf8"), BROKEN);
});

test("기억: 요약이 비었거나 알아볼 수 없으면 대화를 버리지 않는다", { skip }, async () => {
  for (const [i, bad] of [say(""), { out: ["알아볼 수", "없는 출력"] }].entries()) {
    const cid = `bad-${i}`;
    bot.sessions[cid] = { id: "s", runs: 1, last_ctx: 50_000 };
    const r = await ask("!요약", [bad], { cid });
    assert.equal(bot.sessions[cid].id, "s");
    assert.equal(bot.sessions[cid].carry, undefined);
    assert.match(r.all, /요약에 실패/);
  }
});

test("기억: 이어 가던 대화가 사라졌으면 빈 대화를 요약하지 않고, 사라졌다고 알린다", { skip }, async () => {
  bot.sessions.lost = { id: "old", runs: 1, note: "[메모]", note_kind: "pending", note_at: Date.now() };
  const r = await ask("!요약", [gone("old"), say("대화 내용이 없습니다")], { cid: "lost" });
  assert.equal(r.inputs.length, 1);
  assert.match(r.all, /찾을 수 없/);
  assert.equal(bot.sessions.lost.id, undefined);
  assert.equal(bot.sessions.lost.carry, undefined);
  assert.equal(bot.sessions.lost.note, "[메모]", "전할 메모는 남김");
});

test("기억: 요약한 뒤 첫 실행이 실패하고 그 대화까지 사라져도, 요약을 잃지 않는다", { skip }, async () => {
  bot.sessions.carry = { carry: "암호말은 파란고래", runs: 0 };
  await ask("이어서 해줘", [failed], { cid: "carry" });
  const r = await ask("다시 해줘", [gone("s"), say("했어요")], { cid: "carry" });
  assert.equal(r.inputs.length, 2);
  assert.match(r.inputs[1], /파란고래/);
  assert.equal(bot.sessions.carry.carry, undefined, "전하고 나면 지움");
});

test("기억: 요약한 뒤 첫 실행이 실패했으면, 그 대화를 이어 갈 때 요약을 다시 전한다", { skip }, async () => {
  bot.sessions.again = { carry: "암호말은 파란고래", runs: 0 };
  await ask("이어서 해줘", [failed], { cid: "again" });
  assert.match(bot.contextReport("again").body, /요약/, "!맥락에서도 요약이 기다리는 것을 알림");
  const r = await ask("다시 해줘", [say("했어요")], { cid: "again" });
  assert.match(r.inputs[0], /파란고래/);
  assert.equal(bot.sessions.again.carry, undefined);
  assert.doesNotMatch((await ask("또", [say("네")], { cid: "again" })).inputs[0], /파란고래/, "한 번 전하면 끝");
});

test("토큰: 시작도 못 하고 실패한 실행이 대화 길이를 0으로 바꾸지 않는다", { skip }, async () => {
  bot.sessions.len = { id: "s", runs: 1, last_ctx: 120_000 };
  await ask("해줘", [failed], { cid: "len" });
  assert.equal(bot.sessions.len.last_ctx, 120_000);
  assert.equal(bot.sessions.len.runs, 1);
});

test("토큰: COMPACT_AFTER_TOKENS=0이면 길이 때문에 자동 요약하지 않는다", { skip }, async () => {
  bot.sessions.off = { id: "s", runs: 1, last_ctx: 199_000 };
  assert.match((await ask("해줘", [say("했어요")], { cid: "off" })).all, /했어요/);
});

test("토큰: 실패한 실행도 하루 실행 횟수에 센다", { skip }, async () => {
  const before = lastDay().runs;
  await ask("해줘", [{ stderr: "오류", exit: 3 }]);
  assert.equal(lastDay().runs, before + 1);
  await ask("해줘", [say("했어요")]);
  assert.equal(lastDay().runs, before + 2, "성공한 실행은 한 번만");
  bot.sessions.count = { id: "old", runs: 1 };
  await ask("해줘", [gone("old"), say("했어요")], { cid: "count" });
  assert.equal(lastDay().runs, before + 3, "대화가 사라져 아무것도 하지 못한 시도는 세지 않음");
});

test("검토: 오너가 커밋까지 해도 리뷰어에게 변경 내용을 넘긴다", { skip }, async () => {
  const r = await ask("!검토 calc.js 고치고 커밋해줘", [{ ...say("커밋했어요"), write: { "calc.js": "표식-커밋\n" }, commit: true }, say(OK)]);
  assert.match(r.inputs[1], /표식-커밋/);
  assert.doesNotMatch(r.inputs[1], /오너가 파일을 바꾸지 않았다/);
});

test("검토: 중재 판정이 길어도 끝에 적힌 고칠 항목까지 오너와 확인 단계에 넘긴다", { skip }, async () => {
  const ruling = `${"근거 설명. ".repeat(700)}\n9. 마지막 항목을 고쳐라\nRULING: FIX`;
  const r = await ask("!검토 이 구조를 설명해줘", [say("설명 1"), say(CR), say("설명 2"), say(CR), say(ruling), say("설명 3"), say("반영됨.\nCHECK: DONE")]);
  assert.match(r.inputs[5], /마지막 항목을 고쳐라/);
  assert.match(r.inputs[6], /마지막 항목을 고쳐라/);
});

test("검토: 글 중간의 코드 상자에 든 판정은 판정으로 보지 않는다", { skip }, () => {
  assert.equal(bot.verdict("이렇게 쓰면 승인입니다.\n```\nVERDICT: APPROVED\n```\n하지만 이 작업은 승인할 수 없습니다."), "UNKNOWN");
  assert.equal(bot.checkOf("```text\nCHECK: DONE\n```\n2번이 빠졌습니다."), "UNKNOWN");
  assert.equal(bot.verdict("승인할 수 없습니다. 잘못 쓴 예는 이렇습니다.\n```\nVERDICT: APPROVED\n```\n"), "UNKNOWN", "맨 끝의 상자도 예시일 수 있음");
  assert.equal(bot.verdict("승인할 수 없습니다. 잘못 쓴 예는 이렇습니다.\n```\nVERDICT: APPROVED"), "UNKNOWN", "닫지 않은 상자");
  assert.equal(bot.verdict("```js\nadd(1, 2)\n```\n좋아요.\nVERDICT: APPROVED"), "APPROVED");
});

test("검토: 마지막 글은 결과 카드이고, 중재 뒤의 최종 수정도 수정 횟수에 센다", { skip }, async () => {
  const cid = "last-card";
  const big = { usage: { input_tokens: 180_000 } };
  const r = await ask("!검토 이 구조를 설명해줘", [say("설명 1", big), say(CR), say("설명 2", big), say(CR), say("고쳐라.\nRULING: FIX"), say("설명 3", big), say("반영됨.\nCHECK: DONE")], { cid });
  assert.match(r.posts.at(-1), /작업 완료/);
  assert.match(r.posts.at(-1), /대화가 길어졌어요/, "안내는 카드 안에 (따로 올리면 답장 알림이 카드가 아니라 안내로 감)");
  assert.equal(r.all.match(/대화가 길어졌어요/g).length, 1);
  assert.match(r.cards.at(-1).footer, /수정 2회/);
});

test("예약: 대화를 이어 가는 예약의 검토가, 사용자의 결정을 기다리는 메모를 써 버리지 않는다", { skip }, async () => {
  const cid = "sched-note";
  bot.sessions[cid] = { id: "s", runs: 1, note: "[참고: 세전인지 정해 주세요]", note_kind: "pending", note_at: Date.now() };
  for (const f of [callsFile, inputFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("점검했어요"), say(OK)]));
  await bot.runScheduled({ id: 7, channel_id: cid, days: [0], time: "09:00", prompt: "!검토 calc.js 점검", created_by: "1" }, async () => {});
  assert.equal(lines(inputFile).length, 2);
  assert.doesNotMatch(lines(inputFile)[0], /세전인지/);
  assert.match(bot.sessions[cid].note, /세전인지/);
  assert.match((await ask("세전으로 해줘", [say("네")], { cid })).inputs[0], /세전인지/);
});

test("예약: 예약 검토가 새 메모를 남겨도, 먼저 기다리던 메모를 덮어쓰지 않는다", { skip }, async () => {
  const cid = "sched-two";
  bot.sessions[cid] = { id: "s", runs: 0, note: "[참고: 세전인지 정해 주세요]", note_kind: "pending", note_at: Date.now() };
  fs.rmSync(callsFile, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("설명 1"), say(CR), say("설명 2"), say(CR), say("새 쟁점은 사람이 정해야 해요.\nRULING: ESCALATE")]));
  await bot.runScheduled({ id: 8, channel_id: cid, days: [0], time: "09:00", prompt: "!검토 설명해줘", created_by: "1" }, async () => {});
  await ask("!초기화", [], { cid }); // 결정을 기다리는 메모는 초기화해도 남는다
  const r = await ask("세전으로 해줘", [say("네")], { cid });
  assert.match(r.inputs[0], /세전인지/);
  assert.match(r.inputs[0], /새 쟁점/);
});

test("기억: 함께 남긴 메모도 각각 24시간이 지나면 전하지 않는다", { skip }, async () => {
  const cid = "sched-old";
  const hours = (n) => Date.now() - n * 3600_000;
  bot.sessions[cid] = { id: "s", runs: 0, note: "[참고: 세전인지 정해 주세요]", note_kind: "pending", note_at: hours(23) };
  fs.rmSync(callsFile, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("설명 1"), say(CR), say("설명 2"), say(CR), say("새 쟁점은 사람이 정해야 해요.\nRULING: ESCALATE")]));
  await bot.runScheduled({ id: 9, channel_id: cid, days: [0], time: "09:00", prompt: "!검토 설명해줘", created_by: "1" }, async () => {});
  const now = Date.now;
  Date.now = () => now() + 2 * 3600_000; // 두 시간 뒤
  try {
    const r = await ask("그렇게 해줘", [say("네")], { cid });
    assert.match(r.inputs[0], /새 쟁점/);
    assert.doesNotMatch(r.inputs[0], /세전인지/);
    assert.doesNotMatch((await ask("또", [say("네")], { cid })).inputs[0], /새 쟁점/, "전하고 나면 지움");
  } finally {
    Date.now = now;
  }
});

test("검토: 역할 이름으로 올릴 때, 앞에 다른 안내가 있어도 결과 카드는 답장으로 올려 알림이 간다", { skip }, async () => {
  const cid = "card-reply";
  bot.sessions[cid] = { id: "s", runs: 3 }; // 자동 요약 안내가 먼저 올라간다
  for (const f of [callsFile, inputFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("요약"), say("설명"), say(OK)]));
  const replies = [];
  const push = async () => {};
  await bot.handleMessage({ text: "!검토 설명해줘", channelId: cid, authorId: "1", attachments: [], reply: async (t) => void replies.push(String(t)), send: push, sendAs: async () => true, typing: () => () => {} });
  assert.match(replies.at(-1), /작업 완료/);
});

test("초기화: 결정을 기다리는 메모만 남기고, 함께 있던 알아두면 되는 메모(ACCEPT)는 버린다", { skip }, async () => {
  const cid = "sched-accept";
  bot.sessions[cid] = { id: "s", runs: 0, note: "[참고: 세전인지 정해 주세요]", note_kind: "pending", note_at: Date.now() };
  fs.rmSync(callsFile, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([say("설명 1"), say(CR), say("설명 2"), say(CR), say("오너가 맞다는 판정.\nRULING: ACCEPT")]));
  await bot.runScheduled({ id: 10, channel_id: cid, days: [0], time: "09:00", prompt: "!검토 설명해줘", created_by: "1" }, async () => {});
  assert.match(bot.sessions[cid].note, /오너가 맞다는 판정/);
  await ask("!초기화", [], { cid });
  const r = await ask("세전으로 해줘", [say("네")], { cid });
  assert.match(r.inputs[0], /세전인지/);
  assert.doesNotMatch(r.inputs[0], /오너가 맞다는 판정/);
});

// 저장소의 첫 커밋을 없애므로 맨 끝에 둔다 (설정 도우미가 만든 작업 폴더도 첫 커밋이 없다)
test("검토: 커밋이 하나도 없는 저장소에서도 오너의 변경을 알아보고 넘긴다", { skip }, async () => {
  execFileSync("git", ["update-ref", "-d", "HEAD"], { cwd: ws, stdio: "pipe" });
  write("calc.js", "먼저 고친 것\n"); // 올려 둔(staged) 파일을 이미 고친 상태
  const r = await ask("!검토 calc.js 고쳐줘", [{ ...say("고쳤어요"), write: { "calc.js": "표식-첫커밋전\n" } }, say(OK)]);
  assert.match(r.inputs[1], /표식-첫커밋전/);
  assert.doesNotMatch(r.inputs[1], /오너가 파일을 바꾸지 않았다/);
});
