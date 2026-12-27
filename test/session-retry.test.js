// 이어 가던 대화가 정말 사라졌을 때만 요청을 다시 실행하는지 확인한다.
// 사라졌다는 문구는 답변이나 Claude가 읽은 파일에도 들어 있을 수 있다. 그것을 보고 다시 실행하면 끝난 작업을 두 번 하게 된다.
// 사라진 대화의 출력 모양은 실제 Claude Code 2.1.346에 없는 대화를 --resume으로 주고 받은 것이다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-session-"));
const ws = path.join(tmp, "ws");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
fs.mkdirSync(ws);

Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  REVIEW_MODE: "command",
  PERSONAS: "false",
  PROGRESS: "true",
  PROGRESS_REPORT_SEC: "0",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "1000",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const GONE = "No conversation found with session ID: old";
const result = (text, session_id, more = {}) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id, num_turns: 1, usage: {}, ...more });
const failed = (num_turns) => result(undefined, "old", { subtype: "error_during_execution", is_error: true, num_turns });
const toolUse = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "memo.txt" } }] } };
const toolResult = (content) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content }] } });

let seq = 0;
/**
 * 대화를 하나 시작해 둔 채널에 요청을 보낸다. steps는 그 요청에서 불릴 때마다 가짜 Claude가 낼 출력이다.
 * stream이면 진행 상황을 보여 주는 채널(스트림 방식), 아니면 결과만 한 번에 받는 방식이다.
 * 돌려주는 값: 요청에서 Claude를 부를 때마다 이어 간 대화(없으면 null), 올라온 글, 그 뒤 채널의 대화.
 */
async function ask(steps, { stream }) {
  const cid = `session-${++seq}`;
  fs.rmSync(callsFile, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify([{ out: [result("안녕하세요", "old")] }, ...steps]));
  const posts = [];
  const send = async (text) => {
    const push = async (t) => void posts.push(String(t));
    await bot.handleMessage({
      text,
      channelId: cid,
      authorId: "1",
      attachments: [],
      reply: push,
      send: push,
      typing: () => () => {},
      ...(stream ? { status: async () => ({ edit: async () => {}, remove: async () => {} }) } : {}),
    });
  };
  await send("안녕");
  posts.length = 0;
  await send("파일 고쳐줘");
  const calls = fs.readFileSync(callsFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(calls[0], null, "첫 요청은 새 대화로 시작");
  return { calls: calls.slice(1), posts: posts.join("\n"), session: bot.sessions[cid]?.id };
}

test("대화 이어 가기: 성공한 답변이나 경고에 '대화를 찾을 수 없다'는 문구가 있어도 다시 실행하지 않는다", { skip }, async () => {
  const steps = [{ out: [result("'session not found' 오류를 고쳤어요", "old")], stderr: GONE }, { out: [result("두 번째 실행", "new")] }];
  for (const stream of [false, true]) {
    const r = await ask(steps, { stream });
    assert.deepEqual(r.calls, ["old"], `한 번만 실행 (stream=${stream})`);
    assert.match(r.posts, /오류를 고쳤어요/);
    assert.equal(r.session, "old", "대화를 버리지 않음");
  }
});

test("대화 이어 가기: Claude가 읽은 파일에 그 문구가 있어도 다시 실행하지 않는다", { skip }, async () => {
  const r = await ask(
    [{ out: [toolUse, toolResult(`1\t${GONE}\n2\tsession not found`), result("다 고쳤어요", "old")] }, { out: [result("두 번째 실행", "new")] }],
    { stream: true },
  );
  assert.deepEqual(r.calls, ["old"]);
  assert.match(r.posts, /다 고쳤어요/);
  assert.equal(r.session, "old");
});

test("대화 이어 가기: 일을 시작한 뒤에 실패했으면, 오류 출력에 그 문구가 있어도 다시 실행하지 않는다", { skip }, async () => {
  const cases = {
    "도구를 쓴 뒤 결과 없이 끝남": [toolUse, toolResult("ok")],
    "대화가 진행된 뒤 오류로 끝남": [failed(2)],
  };
  for (const [name, out] of Object.entries(cases)) {
    const r = await ask([{ out, stderr: GONE, exit: 1 }, { out: [result("두 번째 실행", "new")] }], { stream: true });
    assert.deepEqual(r.calls, ["old"], name);
    assert.doesNotMatch(r.posts, /두 번째 실행/, name);
  }
});

test("대화 이어 가기: 대화가 정말 사라졌으면 새 대화로 한 번 다시 실행한다", { skip }, async () => {
  for (const [stream, out] of [[true, [failed(0)]], [false, []]]) {
    const r = await ask([{ out, stderr: GONE, exit: 1 }, { out: [result("새 대화에서 했어요", "new")] }], { stream });
    assert.deepEqual(r.calls, ["old", null], `새 대화로 다시 실행 (stream=${stream})`);
    assert.match(r.posts, /새 대화에서 했어요/);
    assert.equal(r.session, "new");
  }
});

test("대화 이어 가기: 일을 하지 않았다는 것이 확실하지 않으면 다시 실행하지 않는다", { skip }, async () => {
  const cases = {
    "스트림 방식인데 결과 줄이 없음": { stream: true, step: { out: [], stderr: GONE, exit: 1 } },
    "한 번에 받는 방식인데 출력이 있음": { stream: false, step: { out: [failed(2)], stderr: GONE, exit: 1 } },
    "사라졌다는 대화가 이어 가던 대화가 아님": { stream: true, step: { out: [failed(0)], stderr: GONE + "er", exit: 1 } },
  };
  for (const [name, { stream, step }] of Object.entries(cases)) {
    const r = await ask([step, { out: [result("두 번째 실행", "new")] }], { stream });
    assert.deepEqual(r.calls, ["old"], name);
    assert.doesNotMatch(r.posts, /두 번째 실행/, name);
  }
});

test("하루 실행 한도: 작업이 끝나 뒷정리를 하는 동안에도 그 작업을 센다", { skip }, async () => {
  await ask([{ out: [result("네", "old")] }], { stream: false });
  const day = Object.keys(bot.usage).at(-1);
  const before = bot.usage[day].runs;
  bot.usage[day].runs = 999; // 한 번 남음
  fs.rmSync(callsFile, { force: true });
  const words = { type: "assistant", message: { content: [{ type: "text", text: "파일을 보겠습니다" }] } };
  fs.writeFileSync(stepsFile, JSON.stringify([{ out: [words, toolUse, result("하나", "a")] }, { out: [result("둘", "b")] }]));
  const posts = [];
  const send = (channelId, onPost) => {
    const push = async (t) => {
      posts.push(String(t));
      await onPost?.(String(t));
    };
    return bot.handleMessage({ text: "해줘", channelId, authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {}, status: async () => ({ edit: async () => {}, remove: async () => {} }) });
  };
  try {
    let tried = false;
    // 첫 마디를 올리는 동안 Claude는 이미 끝났고, 봇은 첫 마디가 올라가기를 기다렸다가 사용량을 적는다
    await send("limit-a", async (t) => {
      if (tried || !t.includes("보겠습니다")) return;
      tried = true;
      for (const end = Date.now() + 15_000; bot.running.size && Date.now() < end; ) await new Promise((r) => setTimeout(r, 10));
      await send("limit-b");
    });
    assert.equal(tried, true);
    assert.equal(fs.readFileSync(callsFile, "utf8").trim().split("\n").length, 1);
    assert.match(posts.join("\n"), /오늘 실행 한도/);
  } finally {
    bot.usage[day].runs = before;
  }
});
