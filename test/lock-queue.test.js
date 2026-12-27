// 차례를 기다리다가 잠겨서 시작하지 않은 작업이, 중단 표시를 남겨 다음 작업을 멈추지 않는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { base32Encode, totpAt, totpCounter } from "../security.js";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const FAKE = fakeClaudeBin("fake-claude-session.cjs");
const skip = FAKE ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)";
const SECRET = base32Encode(Buffer.from("lock-queue-test-key"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-lock-queue-"));
const ws = path.join(tmp, "ws");
const stepsFile = path.join(tmp, "steps.json");
fs.mkdirSync(ws);
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: FAKE || process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: ws,
  FAKE_STEPS: stepsFile,
  FAKE_CALLS: path.join(tmp, "calls.jsonl"),
  FAKE_GO: path.join(tmp, "go"),
  TOTP_SECRET: SECRET,
  PERSONAS: "false",
  PROGRESS: "false",
  APPROVALS: "false",
  SANDBOX: "false",
  DAILY_RUN_LIMIT: "0",
});
// 저장하다 끊겨 깨진 잠금 기록이 있는 채로 봇을 켠다
fs.mkdirSync(process.env.STATE_DIR);
fs.writeFileSync(path.join(process.env.STATE_DIR, "lock.json"), '{"schedules_pau');
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = skip ? null : await import("../bot.js");

test("잠금: 잠금 기록이 깨져 있으면 예약 작업을 멈춘 채로 켠다", { skip }, () => {
  assert.equal(bot.areSchedulesPaused(), true);
  // 깨진 파일은 응급 브레이크 기록이 지워졌을 수도 있으므로 잠긴 것으로 본다 (보안 안전 기준: fail-safe). 코드로 !unlock 하면 복구된다
  assert.equal(bot.unlockGate.lockedManually, true);
});

test("잠금: 기다리다 거절된 작업이 답을 올리는 사이에 또 !잠금해도, 그 표시가 다음 작업에 남지 않는다", { skip }, async () => {
  const done = (text) => ({ out: [{ type: "result", subtype: "success", is_error: false, result: text, session_id: "s", num_turns: 1, usage: {} }] });
  fs.writeFileSync(stepsFile, JSON.stringify([{ ...done("하나"), wait: true }, done("작업함")]));
  const base = totpCounter();
  const say = async (text, onPost) => {
    const out = [];
    const push = async (t) => {
      out.push(String(t));
      await onPost?.(String(t));
    };
    await bot.handleMessage({ text, channelId: "q", authorId: "1", attachments: [], reply: push, send: push, typing: () => () => {} });
    return out.join("\n");
  };
  await say(`!잠금해제 ${totpAt(SECRET, base - 1)}`);
  const first = say("하나");
  // 가짜 Claude가 불린 것을 적은 뒤에 잠근다. 그 전에 끝내면 다음 호출이 다시 '첫 번째'로 세어진다
  for (const end = Date.now() + 15_000; !fs.existsSync(process.env.FAKE_CALLS) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 10));
  let again = false;
  const queued = say("둘", async (t) => {
    if (!/잠겨서/.test(t)) return;
    again = true;
    await say("!잠금");
  });
  await say("!잠금");
  await Promise.all([first, queued]);
  assert.equal(again, true, "거절하는 답을 올리는 사이에 다시 잠갔음");
  await say(`!잠금해제 ${totpAt(SECRET, base)}`);
  assert.match(await say("셋"), /작업함/);
});
