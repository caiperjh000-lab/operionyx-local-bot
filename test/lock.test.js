// 응급 브레이크(!lock)가 잠긴 상태에서 명령을 막는지 시험: npm test
// 보안 안전 기준: 평시에는 잠그지 않는다(명령어·작업은 코드 없이 실행). !lock으로 잠갔을 때만 막고, !unlock으로 코드 없이 푼다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-lock-test-"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  TIMEZONE: "Asia/Seoul",
  TOTP_SECRET: "", // 코드 잠금은 전부 제거됨 — 남은 값이 있어도 시험에 영향 없게 빈 값으로 고정
  // .env의 설정이 시험에 안 새게 원하는 값으로 고정한다 (Bash 도구가 있으면 샌드박스 보고가 달라짐, APPROVALS가 켜지면 승인 보고가 달라짐)
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  APPROVALS: "false",
});
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

function fakeMsg(text, authorId = "1") {
  const sent = [];
  return {
    text,
    authorId,
    channelId: "c-lock",
    reply: async (t) => { sent.push(String(t)); return sent[sent.length - 1]; },
    send: async (t) => { sent.push(String(t)); },
    typing: () => () => {},
    sent,
  };
}

test("평시에는 잠금이 아니다 — 명령은 코드 없이 바로 실행된다", async () => {
  // 잠긴 상태가 아니면: !lock을 치지 않았으므로 평시(명령어·작업은 코드 없이 실행)
  assert.equal(bot.unlockGate.lockedManually, false);
  assert.equal(bot.unlockGate.enabled, true); // 게이트는 항상 켜져 있다(코드는 없음)
  const free = fakeMsg("!status");
  await bot.handleMessage(free);
  assert.equal(free.sent.length, 1);
  assert.doesNotMatch(free.sent[0], /잠겨 있어요/); // 잠긴 상태 답장이 뜨지 않는다
});

test("!lock으로 잠그면 평시가 아니라 잠긴 상태가 된다", async () => {
  const msg = fakeMsg("!lock");
  await bot.handleMessage(msg);
  assert.match(msg.sent.join("\n"), /잠갔어요/);
  assert.equal(bot.unlockGate.lockedManually, true); // 잠김이 남는다 (재시작에도 lock.json으로 이어감)
  await bot.handleMessage(fakeMsg("!unlock")); // 다음 시험을 위해 평시로 되돌린다
});

test("잠긴 상태에서 명령은 거부되지만 10분 보관은 된다 (!unlock을 기다림)", async () => {
  await bot.handleMessage(fakeMsg("!lock")); // 잠근다
  const msg = fakeMsg("!status");
  await bot.handleMessage(msg);
  const out = msg.sent.join("\n");
  assert.match(out, /봇이 잠겨 있어요/); // 거부 답장
  assert.match(out, /10분/); // 보관 안내 (코드가 아니라 !unlock을 기다린다)
  await bot.handleMessage(fakeMsg("!unlock")); // 평시로 되돌린다 (보관된 !status는 이때 다시 실행된다)
});

test("!unlock은 코드 없이 잠금을 푼다 (다른 사람이 불러도 바로 풀림)", async () => {
  await bot.handleMessage(fakeMsg("!lock")); // 잠근다
  const msg = fakeMsg("!unlock"); // 코드를 몰라도 풀 수 있다 (!unlock은 즉시 해제)
  await bot.handleMessage(msg);
  assert.match(msg.sent.join("\n"), /풀었어요/);
  assert.equal(bot.unlockGate.lockedManually, false); // 잠금이 풀렸다
});

test("잠긴 상태에서 오너가 락을 건 뒤 코드를 몰라도 !unlock으로 바로 풀 수 있다", async () => {
  // 계정 탈취를 막는 응급 브레이크: 평시엔 잠그지 않는다. 잠갔을 때만 코드를 기다리지 않고 !unlock으로 푼다.
  await bot.handleMessage(fakeMsg("!lock")); // 오너가 락을 건다 (코드는 없다)
  assert.equal(bot.unlockGate.lockedManually, true);
  await bot.handleMessage(fakeMsg("!status")); // 잠긴 상태의 명령: 거부·보류
  const msg = fakeMsg("!unlock");
  await bot.handleMessage(msg);
  assert.match(msg.sent.join("\n"), /풀었어요/);
  assert.equal(bot.unlockGate.lockedManually, false); // 잠금이 풀렸다
});

test("이미 잠겼을 때 !lock은 다시 잠그지 않고 알린다", async () => {
  await bot.handleMessage(fakeMsg("!lock")); // 잠근다
  const msg = fakeMsg("!lock");
  await bot.handleMessage(msg);
  assert.match(msg.sent.join("\n"), /이미 잠금 상태/);
  await bot.handleMessage(fakeMsg("!unlock")); // 평시로 되돌린다
});

test("잠기지 않았을 때 !unlock은 상태를 알리고 그냥 둔다", async () => {
  // 평시(잠기지 않음)에 !unlock을 보내도 아무 일도 일어나지 않는다 — 이미 열려 있다.
  assert.equal(bot.unlockGate.lockedManually, false); // 평시: 잠기지 않았다
  const msg = fakeMsg("!unlock");
  await bot.handleMessage(msg);
  assert.match(msg.sent.join("\n"), /잠금 상태가 아니에요/);
});

test("!lock 후 !unlock을 치면 보관했던 메시지가 실행된다", async () => {
  // 잠긴 상태에서 명령을 보내면 보관된다. !unlock으로 풀면 보관했던 메시지가 다시 실행된다.
  await bot.handleMessage(fakeMsg("!lock")); // 잠긴 상태로 만든다
  const held = fakeMsg("!status");
  await bot.handleMessage(held); // 잠긴 상태: 거부·보류 (10분 보관)
  assert.match(held.sent.join("\n"), /봇이 잠겨 있어요/);
  await bot.handleMessage(fakeMsg("!unlock")); // 코드를 몰라도 풀 수 있다
  // runHeldMessage가 보관 메시지를 handleMessage에 다시 넣으므로, 보관했던 메시지에도 답장이 남는다.
  assert.ok(held.sent.length > 1, "보관했던 메시지가 !unlock 뒤 다시 실행돼야 한다");
});