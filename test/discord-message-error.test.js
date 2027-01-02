// 디스코드 10008(Unknown Message) 허용: 진행 카드·상태 표시가 사라진 메시지를 만났을 때
// "정말 없어졌다"고 인정하고 조용히 포기하는 포팅 시험 (EJClaw discord-message-error 포팅)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-msg-error-"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath, // 실행 파일이 있기만 하면 됨
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  TIMEZONE: "Asia/Seoul",
});
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

test("10008 허용: 디스코드의 권위 있는 부재(메시지 사라짐)만 인정한다", () => {
  // 숫자 코드와 숫자 문자열 코드를 모두 인정한다
  assert.equal(bot.isUnknownDiscordMessage({ code: 10008, status: 404 }), true);
  assert.equal(bot.isUnknownDiscordMessage({ code: "10008", status: 404 }), true);
  // rawError 안에 중첩된 코드도 확인한다 (디스코드 REST 오류 모양)
  assert.equal(bot.isUnknownDiscordMessage({ rawError: { code: 10008 }, status: 404 }), true);
  assert.equal(bot.isUnknownDiscordMessage({ rawError: { code: "10008" } }), true);
  // 10008 아닌 404(접근 거부 등)는 부재로 보지 않는다
  assert.equal(bot.isUnknownDiscordMessage({ code: 50001, status: 404 }), false);
  // 서버 오류는 일시적이므로 부재가 아니다
  assert.equal(bot.isUnknownDiscordMessage({ code: 500 }), false);
  assert.equal(bot.isUnknownDiscordMessage({ status: 500 }), false);
  // 코드 없는 오류·객체가 아닌 값은 모두 아니요
  assert.equal(bot.isUnknownDiscordMessage({}), false);
  assert.equal(bot.isUnknownDiscordMessage(null), false);
  assert.equal(bot.isUnknownDiscordMessage(undefined), false);
  assert.equal(bot.isUnknownDiscordMessage("10008"), false, "문자열 전체는 코드가 아니다");
});

test("10008 래핑: 메시지가 사라졌으면 null, 다른 오류는 그대로 다시 던진다", async () => {
  // 10008이면 옛 메시지를 포기하고 null
  const missing = await bot.resolveExistingDiscordMessage(async () => {
    throw { code: 10008, status: 404 };
  });
  assert.equal(missing, null, "10008은 null(포기)");

  // 10008 아닌 오류(일시적 실패)는 같은 객체로 다시 던진다 — 삼키지 않는다
  const transient = new Error("디스코드 503");
  let caught = null;
  try {
    await bot.resolveExistingDiscordMessage(async () => {
      throw transient;
    });
  } catch (e) {
    caught = e;
  }
  assert.equal(caught, transient, "10008 아닌 오류는 원본 그대로 재전파");

  // 성공하면 조작의 결과를 그대로 돌려준다
  const ok = await bot.resolveExistingDiscordMessage(async () => "편집됨");
  assert.equal(ok, "편집됨");
});