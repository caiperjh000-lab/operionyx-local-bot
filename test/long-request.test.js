// 긴 요청의 끝에 적은 조건이 리뷰어·중재자·메모에 빠지지 않고 전해지는지 확인한다.
// 실제 Claude로 재 보니, 끝이 잘리면 리뷰어가 조건을 어긴 작업을 승인하고, 조건을 지킨 작업은 '요청하지 않은 일'이라며 되돌리라고 했다.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-long-"));
const ws = path.join(tmp, "ws");
const stepsFile = path.join(tmp, "steps.json");
const callsFile = path.join(tmp, "calls.jsonl");
const inputFile = path.join(tmp, "input.jsonl");
fs.mkdirSync(ws);
if (hasGit) execFileSync("git", ["init", "-q"], { cwd: ws }); // 파일을 바꾸지 않았는지는 git으로 안다
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: callsFile,
  FAKE_INPUT: inputFile,
  REVIEW_MODE: "command",
  REVIEW_ROUNDS: "3",
  ARBITER_MODE: "on",
  ARBITER_WHEN: "no_progress,rebuttal,loop",
  VERIFY_FINAL_FIX: "true",
  REPORT_MAX_CHARS: "3000",
  REVIEW_DIFF_MAX_CHARS: "12000",
  PERSONAS: "false",
  PROGRESS: "false",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "0",
  COMPACT_AFTER_RUNS: "0",
  COMPACT_AFTER_TOKENS: "0",
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

const say = (text) => ({ out: [{ type: "result", subtype: "success", is_error: false, result: text, session_id: "s", num_turns: 1, usage: {} }] });
const CR = "틀렸어요.\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED";
const OK = "좋아요.\nVERDICT: APPROVED";
const HEAD = "이름을 가나다순으로 정렬해줘.";
const TAIL = "꼭 지킬 조건: 탈퇴한 회원은 빼줘.";
const longTask = (n) => `${HEAD}\n${"배경 설명. ".repeat(Math.ceil(n / 7))}\n${TAIL}`;

async function ask(text, steps, cid) {
  for (const f of [callsFile, inputFile]) fs.rmSync(f, { force: true });
  fs.writeFileSync(stepsFile, JSON.stringify(steps));
  const push = async () => {};
  await bot.handleMessage({ text, channelId: cid, authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {} });
  return fs.existsSync(inputFile) ? fs.readFileSync(inputFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
}

test("긴 요청: 디스코드에서 보낼 수 있는 길이(4,000자)의 요청은 리뷰어와 중재자에게 끝까지 그대로 넘긴다", { skip }, async () => {
  const task = longTask(3900);
  const inputs = await ask(`!검토 ${task}`, [say("설명 1"), say(CR), say("설명 2"), say(CR), say("RULING: ACCEPT")], "long-1");
  assert.equal(inputs.length, 5);
  for (const i of [1, 3, 4]) assert.ok(inputs[i].includes(task), `${i}번째 실행에 요청이 온전히 들어 있어야 함`);
});

test("긴 요청: 그보다 훨씬 길면 가운데만 줄이고, 처음과 끝은 남긴다", { skip }, async () => {
  const inputs = await ask(`!검토 ${longTask(40000)}`, [say("설명"), say(OK)], "long-2");
  assert.ok(inputs[1].includes(HEAD));
  assert.ok(inputs[1].includes(TAIL));
  assert.match(inputs[1], /가운데 [\d,]+자 생략/);
  assert.ok(inputs[1].length < 12000, `길이 ${inputs[1].length}`);
});

test("긴 요청: 결정을 기다리는 메모에도 원래 요청의 처음과 끝이 남는다", { skip }, async () => {
  const cid = "long-3";
  await ask(`!검토 ${longTask(3000)}`, [say("설명 1"), say(CR), say("설명 2"), say(CR), say("사람이 정해야 해요.\nRULING: ESCALATE")], cid);
  await ask("!초기화", [], cid);
  const inputs = await ask("그대로 진행해줘", [say("네")], cid);
  assert.ok(inputs[0].includes(HEAD));
  assert.ok(inputs[0].includes(TAIL));
});

test("긴 답변: 파일을 바꾸지 않은 요청에서는 오너의 답변이 검토 대상이므로, 3,000자를 넘어도 끝까지 넘긴다", { skip }, async () => {
  const answer = (n) => `결론 ${n}부터 말하면 이래요.\n${"근거 설명. ".repeat(600)}\n마지막 권고 ${n}: 바로 배포하세요.`;
  const inputs = await ask("!검토 이 구조를 분석해줘", [say(answer(1)), say(CR), say(answer(2)), say(CR), say("1. 권고를 고쳐라\nRULING: FIX"), say(answer(3)), say("반영됨.\nCHECK: DONE")], "long-4");
  assert.equal(inputs.length, 7);
  for (const [i, n] of [[1, 1], [3, 2], [4, 2], [6, 3]]) assert.ok(inputs[i].includes(answer(n)), `${i}번째 실행에 답변이 온전히 들어 있어야 함`);
});

test("긴 요청: 가운데를 줄일 때 그림 글자를 반으로 쪼개지 않는다", { skip }, async () => {
  const cid = "long-5";
  await ask(`!검토 ${"가".repeat(399)}🚫${"나".repeat(500)}🚫${"다".repeat(399)}`, [say("설명 1"), say(CR), say("설명 2"), say(CR), say("RULING: ESCALATE")], cid);
  assert.match(bot.sessions[cid].note, /가운데 [\d,]+자 생략/);
  assert.ok(bot.sessions[cid].note.isWellFormed());
});

test("긴 검토 의견: 3,000자를 넘어도 오너·리뷰어·중재자에게 마지막 지적까지 그대로 넘긴다", { skip }, async () => {
  const review = (n) => `1. 첫 지적 ${n}\n${"근거 설명. ".repeat(600)}\n9. 마지막 지적 ${n}: 탈퇴한 회원이 빠지지 않았어요.`;
  const inputs = await ask(
    "!검토 이 구조를 분석해줘",
    [say("설명 1"), say(`${review(1)}\nPROGRESS: YES\nVERDICT: CHANGES_REQUESTED`), say("설명 2"), say(`${review(2)}\n${CR}`), say("RULING: ACCEPT")],
    "long-6",
  );
  assert.equal(inputs.length, 5);
  assert.ok(inputs[2].includes(review(1)), "오너가 고칠 때");
  assert.ok(inputs[3].includes(review(1)), "리뷰어가 앞선 지적을 다시 확인할 때");
  assert.ok(inputs[4].includes(review(2)), "중재자가 판정할 때");
});
