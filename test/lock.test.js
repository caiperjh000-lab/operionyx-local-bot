// 인증 앱 코드 잠금을 켰을 때 봇이 명령을 막는지 시험: npm test
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { base32Encode, totpAt, totpCounter } from "../security.js";

const SECRET = base32Encode(Buffer.from("lock-test-secret-123"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-lock-test-"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  TIMEZONE: "Asia/Seoul",
  TOTP_SECRET: SECRET,
  // .env의 설정이 시험에 안 새게 원하는 값으로 고정한다 (Bash 도구가 있으면 샌드박스 보고가 달라짐, APPROVALS가 켜지면 승인 보고가 달라짐)
  ALLOWED_TOOLS: "Read,Edit,Write,Glob,Grep",
  APPROVALS: "false",
});
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

function fakeMsg(text, authorId = "1") {
  const replies = [];
  return {
    replies,
    deleted: false,
    msg: {
      text,
      channelId: "c1",
      authorId,
      reply: async (t) => replies.push(String(t)), // 카드로 오는 답은 글로 바꿔서 확인
      send: async (t) => replies.push(String(t)),
      typing: () => () => {},
      deleteSource() {
        this.deleted = true;
        return Promise.resolve();
      },
    },
  };
}

test("잠긴 상태에서는 작업·명령을 받지 않음", async () => {
  for (const text of ["파일 정리해줘", "!status", "!schedule 09:00 백업", "!reset"]) {
    const m = fakeMsg(text);
    await bot.handleMessage(m.msg);
    assert.equal(m.replies.length, 1, text);
    assert.match(m.replies[0], /잠겨 있어요/, text);
  }
});

test("도움말은 잠겨 있어도 볼 수 있음", async () => {
  const m = fakeMsg("!help");
  await bot.handleMessage(m.msg);
  assert.match(m.replies[0], /!unlock/);
});

test("틀린 코드는 거부, 맞는 코드면 풀리고 !lock 하면 다시 잠김", async () => {
  const bad = fakeMsg("!unlock 000000");
  await bot.handleMessage(bad.msg);
  assert.match(bad.replies[0], /맞지 않아요/);
  assert.equal(bot.unlockGate.isUnlocked("1"), false);

  const code = totpAt(SECRET, totpCounter());
  const good = fakeMsg(`!unlock ${code}`);
  await bot.handleMessage(good.msg);
  assert.match(good.replies[0], /풀었어요/);
  assert.equal(good.msg.deleted, true, "코드 메시지를 지우려고 시도");
  assert.equal(bot.unlockGate.isUnlocked("1"), true);

  const status = fakeMsg("!status");
  await bot.handleMessage(status.msg);
  assert.match(status.replies[0], /코드 잠금 켬/);

  const lock = fakeMsg("!lock");
  await bot.handleMessage(lock.msg);
  assert.match(lock.replies[0], /잠갔어요/);
  assert.equal(bot.unlockGate.isUnlocked("1"), false);
});

test("! 뒤에 띄어쓰기가 있어도 잠금 해제 명령은 알아듣는다", async () => {
  // 실제로 일어난 일: "! 잠금해제 123456"처럼 치면 명령 인식을 못 해 잠금에서 못 나오던 문제
  const code = totpAt(SECRET, totpCounter() + 1); // 직전 시험이 쓴 코드 다음 칸 (재사용 거부 방지)
  const m = fakeMsg(`! 잠금해제 ${code}`);
  await bot.handleMessage(m.msg);
  assert.match(m.replies[0], /풀었어요/);
  assert.equal(bot.unlockGate.isUnlocked("1"), true);
  // 다른 시험에 영향 없게 다시 잠근다
  const lock = fakeMsg("!lock");
  await bot.handleMessage(lock.msg);
  assert.equal(bot.unlockGate.isUnlocked("1"), false);
});

test("!security: 잠겨 있으면 보여주지 않고, 풀면 점검 결과를 보여준다", async () => {
  bot.unlockGate.lockAll();
  const locked = fakeMsg("!security");
  await bot.handleMessage(locked.msg);
  assert.match(locked.replies[0], /잠겨 있어요/);
  assert.doesNotMatch(locked.replies.join("\n"), /보안 점검/);

  const report = String(bot.securityReport());
  assert.match(report, /✅ 인증 앱 코드 잠금: 켜짐/);
  assert.match(report, /✅ 비밀값 가리기: 켜짐/);
  assert.match(report, /✅ 채팅 승인: 꺼짐/);
  assert.match(report, /✅ 허용된 사용자: 1명/);
  assert.match(report, /➖ 샌드박스: 꺼짐 \(셸 명령을 허용하지 않아 필요 없음\)/);
  assert.match(report, /최근 24시간[^]*잠긴 상태에서 온 요청 \d+회/, "방금 거부된 요청이 집계됨");
  assert.doesNotMatch(report, new RegExp(SECRET), "비밀값은 나오지 않음");
  assert.doesNotMatch(report, /test-token/);
});
