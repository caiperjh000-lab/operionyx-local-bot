// 인증 앱 코드 잠금(응급 브레이크 !lock)이 명령을 막는지 시험: npm test
// 보안 안전 기준: 평시에는 잠그지 않는다(명령어·작업은 코드 없이 실행). !lock으로 잠갔을 때만 막고, 코드로만 푼다.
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
const { testEnv } = await import("../tools/testenv.mjs");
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

// 잠긴 상태(응급 브레이크)로 되돌린다: 앞 시험의 잠금 상태에 영향받지 않게 매 시험이 스스로 잠근다
const lockNow = async () => {
  const m = fakeMsg("!lock");
  await bot.handleMessage(m.msg);
  assert.match(m.replies[0], /잠갔어요/);
};

// 게이트를 '평시(잠기지 않음)'로 되돌린다. 코드는 쓰지 않는다 — 코드 칸(usedCounter)은 모든 시험이 공용이라
// 앞 시험이 쓴 코드 칸에 또 같은 칸 코드를 보내면 '재사용'으로 거부된다. 잠금/해제 흐름 자체는 아래 시험들이 확인한다.
const unlockDirect = () => {
  bot.unlockGate.manual = false;
  bot.unlockGate.until.clear();
  bot.unlockGate.fails.clear();
  bot.unlockGate.usedCounter = -1;
};

test("잠긴 상태에서는 작업·명령을 받지 않음", async () => {
  // 평시(재시작 직후)에는 잠기지 않는다: 코드가 없어도 명령어가 바로 실행된다
  assert.equal(bot.unlockGate.lockedManually, false, "평시에는 !lock으로 잠가기 전이라 명령을 막지 않음");
  const free = fakeMsg("!status");
  await bot.handleMessage(free.msg);
  assert.equal(free.replies.length, 1);
  assert.doesNotMatch(free.replies[0], /잠겨 있어요/);
  // !lock(응급 브레이크)을 걸면 그때부터 명령어·작업을 받지 않는다
  await lockNow();
  for (const text of ["파일 정리해줘", "!status", "!schedule 09:00 백업", "!reset"]) {
    const m = fakeMsg(text);
    await bot.handleMessage(m.msg);
    assert.equal(m.replies.length, 1, text);
    assert.match(m.replies[0], /잠겨 있어요/, text);
  }
  // 풀리면 다시 받는다 (코드 칸을 쓰지 않게 게이트를 직접 되돌린다)
  unlockDirect();
  const afterUnlock = fakeMsg("!status");
  await bot.handleMessage(afterUnlock.msg);
  assert.doesNotMatch(afterUnlock.replies[0], /잠겨 있어요/);
});

test("도움말은 잠겨 있어도 볼 수 있음", async () => {
  await lockNow();
  const m = fakeMsg("!help");
  await bot.handleMessage(m.msg);
  assert.equal(m.replies.length, 1);
  assert.match(m.replies[0], /!unlock/);
  assert.doesNotMatch(m.replies[0], /잠겨 있어요/, "보류 안내가 아니라 도움말이어야 함");
  unlockDirect(); // 다른 시험에 영향 없게 평시로 되돌린다
});

test("틀린 코드는 거부, 맞는 코드면 풀리고 !lock 하면 다시 잠김", async () => {
  await lockNow();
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
  assert.equal(bot.unlockGate.lockedManually, false, "맞는 코드를 쓰면 응급 잠금이 풀린다");

  const status = fakeMsg("!status");
  await bot.handleMessage(status.msg);
  assert.match(status.replies[0], /코드 잠금 켬/);

  const lock = fakeMsg("!lock");
  await bot.handleMessage(lock.msg);
  assert.match(lock.replies[0], /잠갔어요/);
  assert.equal(bot.unlockGate.isUnlocked("1"), false);
  assert.equal(bot.unlockGate.lockedManually, true);
  // 다음 시험(띄어쓰기 있는 !잠금해제)이 잠긴 상태에서 시작하게 둔다
});

test("! 뒤에 띄어쓰기가 있어도 잠금 해제 명령은 알아듣는다", async () => {
  // 실제로 일어난 일: "! 잠금해제 123456"처럼 치면 명령 인식을 못 해 잠금에서 못 나오던 문제
  const code = totpAt(SECRET, totpCounter() + 1); // 직전 시험이 쓴 코드 다음 칸 (재사용 거부 방지)
  const m = fakeMsg(`! 잠금해제 ${code}`);
  await bot.handleMessage(m.msg);
  assert.match(m.replies[0], /풀었어요/);
  assert.equal(bot.unlockGate.isUnlocked("1"), true);
  // 다른 시험에 영향 없게 다시 잠근다
  await lockNow();
});

test("!security: 잠겨 있으면 보여주지 않고, 풀면 점검 결과를 보여준다", async () => {
  await lockNow(); // 이미 잠겼을 수도 있으니 다시 잠가 두고 확인한다
  const locked = fakeMsg("!security");
  await bot.handleMessage(locked.msg);
  assert.match(locked.replies[0], /잠겨 있어요/);
  assert.doesNotMatch(locked.replies.join("\n"), /보안 점검/);

  const report = String(bot.securityReport());
  assert.match(report, /✅ 인증 앱 코드 잠금: 켜짐/);
  assert.match(report, /!잠금 걸린 상태/, "지금 !lock으로 잠긴 상태를 알려준다");
  assert.match(report, /✅ 비밀값 가리기: 켜짐/);
  assert.match(report, /✅ 채팅 승인: 꺼짐/);
  assert.match(report, /✅ 허용된 사용자: 1명/);
  assert.match(report, /➖ 샌드박스: 꺼짐 \(셸 명령을 허용하지 않아 필요 없음\)/);
  assert.match(report, /최근 24시간[^]*잠긴 상태에서 온 요청 \d+회/, "방금 거부된 요청이 집계됨");
  assert.doesNotMatch(report, new RegExp(SECRET), "비밀값은 나오지 않음");
  assert.doesNotMatch(report, /test-token/);
});

test("잠긴 상태에서 코드만 보내면 그 자리에서 풀리고, 보류했던 메시지가 바로 실행된다", async () => {
  // 코드 칸(usedCounter)은 모든 사용자에게 공통이라 앞 시험들과 칸이 충돌할 수 있다 — 매 경우 전에 게이트 상태를 되돌린다
  const resetGate = () => {
    bot.unlockGate.until.clear();
    bot.unlockGate.fails.clear();
    bot.unlockGate.usedCounter = -1;
    bot.unlockGate.manual = true; // 잠긴 상태(응급 브레이크)로 되돌린다
  };
  try {
    // 1) 틀린 코드는 거부하고 보관 메시지는 남긴다. 맞는 코드를 치면 풀리면서 보관했던 메시지가 바로 실행된다
    resetGate();
    const held = fakeMsg("!status");
    await bot.handleMessage(held.msg);
    assert.equal(held.replies.length, 1);
    assert.match(held.replies[0], /잠겨 있어요/, "보관 안내가 나옴");
    assert.match(held.replies[0], /코드/, "코드를 요구함");
    const bad = fakeMsg("000000");
    await bot.handleMessage(bad.msg);
    assert.match(bad.replies[0], /맞지 않아요/);
    assert.equal(held.replies.length, 1, "틀린 코드에서는 실행하지 않음");
    const good = fakeMsg(totpAt(SECRET, totpCounter()));
    await bot.handleMessage(good.msg);
    assert.match(good.replies[0], /풀었어요/);
    assert.equal(good.msg.deleted, true, "코드 메시지는 지우려고 시도");
    assert.equal(bot.unlockGate.isUnlocked("1"), true);
    assert.equal(held.replies.length, 2, "보류했던 메시지가 바로 실행됨");
    assert.match(held.replies[1], /코드 잠금 켬/);

    // 2) !잠금해제 명령 경로에서도 보관 메시지가 실행된다
    resetGate();
    const held2 = fakeMsg("!status");
    await bot.handleMessage(held2.msg);
    assert.match(held2.replies[0], /잠겨 있어요/);
    const viaCmd = fakeMsg(`!잠금해제 ${totpAt(SECRET, totpCounter())}`);
    await bot.handleMessage(viaCmd.msg);
    assert.match(viaCmd.replies[0], /풀었어요/);
    assert.equal(held2.replies.length, 2, "!잠금해제로 풀어도 보류 메시지가 실행됨");
    assert.match(held2.replies[1], /코드 잠금 켬/);

    // 3) !lock으로 잠그면 보관 메시지는 버린다 (나중에 풀어도 실행되지 않음)
    resetGate();
    const held3 = fakeMsg("!status");
    await bot.handleMessage(held3.msg);
    assert.match(held3.replies[0], /잠겨 있어요/);
    const lock = fakeMsg("!lock");
    await bot.handleMessage(lock.msg);
    assert.match(lock.replies[0], /잠갔어요/);
    const after = fakeMsg(totpAt(SECRET, totpCounter()));
    await bot.handleMessage(after.msg);
    assert.match(after.replies[0], /풀었어요/);
    assert.equal(held3.replies.length, 1, "!lock으로 잠그면 보류 메시지는 버려짐");
  } finally {
    bot.unlockGate.lockAll(); // 다른 시험에 영향 없게 다시 잠긴다
  }
});