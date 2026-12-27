// 작업이 도는 도중에 온 !중단·!초기화가 사라지지 않는지 확인한다.
// 자동 요약을 하는 동안이나 단계 사이처럼, 사용자가 시킨 작업의 Claude가 아직 뜨지 않은 틈을 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-stop-"));
const ws = path.join(tmp, "ws");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
const goFile = path.join(tmp, "go");
fs.mkdirSync(ws);

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  FAKE_GO: goFile,
  REVIEW_MODE: "command",
  PERSONAS: "false",
  PROGRESS: "false",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "0",
  COMPACT_AFTER_RUNS: "1", // 한 번 일한 대화는 다음 요청 때 자동으로 요약한다
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const result = (text, session_id) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id, num_turns: 1, usage: {} });
const say = (text, session_id, more = {}) => ({ out: [result(text, session_id)], ...more });
const callCount = () => (fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").trim().split("\n").length : 0);

let seq = 0;
/** 가짜 Claude가 낼 답을 정해 둔 새 채널. send(글)로 보내고 posts에 올라온 글이 쌓인다. */
function channel(steps) {
  const cid = `stop-${++seq}`;
  for (const f of [callsFile, goFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const ch = { cid, posts: [], onPost: null };
  const push = async (t) => {
    ch.posts.push(String(t));
    await ch.onPost?.(String(t));
  };
  ch.push = push;
  ch.send = (text) => bot.handleMessage({ text, channelId: cid, authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {} });
  return ch;
}
async function until(ok, what) {
  for (const end = Date.now() + 15_000; !ok(); await new Promise((r) => setTimeout(r, 10))) {
    if (Date.now() > end) throw new Error(`기다려도 오지 않음: ${what}`);
  }
}

test("중단: 자동 요약을 하는 동안 !중단하면, 이어서 하려던 작업을 시작하지 않는다", { skip }, async () => {
  const ch = channel([say("안녕하세요", "old"), say("요약", "old", { wait: true }), say("작업함", "new")]);
  await ch.send("안녕");
  const work = ch.send("파일 고쳐줘");
  await until(() => callCount() === 2, "요약 시작");
  await ch.send("!중단");
  await work;
  assert.equal(callCount(), 2, "요약 뒤에 Claude를 더 부르지 않음");
  assert.doesNotMatch(ch.posts.join("\n"), /작업함/);
  assert.equal(bot.sessions[ch.cid]?.id, "old", "대화는 그대로 남음");
});

test("중단: 자동 요약이 끝났다는 글을 올리는 동안 !중단해도, 이어서 하려던 작업을 시작하지 않는다", { skip }, async () => {
  const ch = channel([say("안녕하세요", "old"), say("요약", "old"), say("작업함", "new")]);
  await ch.send("안녕");
  ch.onPost = async (t) => {
    if (t.startsWith("🗜️")) await ch.send("!중단");
  };
  await ch.send("파일 고쳐줘");
  assert.equal(callCount(), 2);
  assert.doesNotMatch(ch.posts.join("\n"), /작업함/);
});

test("중단: 예약 작업이 시작한다는 글을 올리는 동안 !중단하면, 그 예약 작업을 시작하지 않는다", { skip }, async () => {
  const ch = channel([say("작업함", "new")]);
  ch.onPost = async (t) => {
    if (t.startsWith("⏰")) await ch.send("!중단");
  };
  await bot.runScheduled({ id: 1, channel_id: ch.cid, prompt: "파일 고쳐줘" }, ch.push);
  assert.equal(callCount(), 0);
  assert.doesNotMatch(ch.posts.join("\n"), /작업함/);
});

test("중단: 중단한 뒤에 새로 보낸 작업은 그대로 실행한다", { skip }, async () => {
  const ch = channel([say("안녕하세요", "old"), say("요약", "old", { wait: true }), say("요약", "old"), say("작업함", "new")]);
  await ch.send("안녕");
  const work = ch.send("파일 고쳐줘");
  await until(() => callCount() === 2, "요약 시작");
  await ch.send("!중단");
  await work;
  await ch.send("다시 고쳐줘");
  assert.match(ch.posts.at(-1), /작업함/);
});

test("초기화: 작업하는 도중에 !초기화하면, 작업이 끝난 뒤 다음 요청은 새 대화로 시작한다", { skip }, async () => {
  const ch = channel([say("작업함", "old", { wait: true }), say("새 대화", "new")]);
  const work = ch.send("파일 고쳐줘");
  await until(() => callCount() === 1, "작업 시작");
  await ch.send("!초기화");
  fs.writeFileSync(goFile, "");
  await work;
  assert.match(ch.posts.join("\n"), /작업함/, "하던 작업의 결과는 받음");
  await ch.send("다음 일 해줘");
  assert.deepEqual(fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)), [null, null]);
});

test("초기화: 작업하는 도중에 !초기화하고 봇을 꺼도, 저장된 대화가 남지 않는다", { skip }, async () => {
  const saved = () => JSON.parse(fs.readFileSync(path.join(tmp, "state", "sessions.json"), "utf8"));
  const ch = channel([say("작업함", "old")]);
  let atExit = null;
  ch.onPost = async (t) => {
    if (!t.includes("작업함")) return;
    await ch.send("!초기화");
    bot.flushResets(); // 봇이 꺼질 때 하는 일
    atExit = saved();
  };
  await ch.send("파일 고쳐줘");
  assert.ok(atExit, "결과를 올리는 사이에 초기화했음");
  assert.equal(atExit[ch.cid], undefined);
});
