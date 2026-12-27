// 보안 점검에서 찾은 약점이 다시 생기지 않는지 확인하는 시험
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { base32Encode, countAlerts, totpAt, totpCounter } from "../security.js";
import { fakeClaudeBin } from "../tools/fake-bin.mjs";

const SECRET = base32Encode(Buffer.from("hardening-test-secret"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-hardening-test-"));
const WS = path.join(tmp, "ws");
const OUTSIDE = path.join(tmp, "outside"); // 작업 폴더 밖 (지키려는 곳)
fs.mkdirSync(OUTSIDE);
// 가짜 Claude(tools/fake-claude.cjs): 받은 환경변수와 인자를 파일에 적고, 지시에 "HANG"이 있으면 멈춰 있는다.
// 윈도우에서는 스크립트를 바로 실행할 수 없어서 실행 파일로 묶어 쓴다:
// FAKE_CLAUDE_BIN으로 받거나(확인 워크플로가 만들어 줌), Node 25.5 이상이면 여기서 직접 묶는다.
let FAKE = process.env.FAKE_CLAUDE_BIN || "";
if (!FAKE && process.platform !== "win32") {
  FAKE = path.join(tmp, "fake-claude.cjs");
  fs.copyFileSync(new URL("../tools/fake-claude.cjs", import.meta.url), FAKE);
  fs.chmodSync(FAKE, 0o755);
}
if (!FAKE) FAKE = fakeClaudeBin("fake-claude.cjs") || "";
const hasFake = Boolean(FAKE);
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-bot-token-value",
  ANTHROPIC_API_KEY: "sk-test-api-key",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: hasFake ? FAKE : process.execPath,
  FAKE_CLAUDE_DIR: tmp,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: WS,
  TOTP_SECRET: SECRET,
  ATTACH_KEEP_HOURS: "1",
  DENY_RULES: "Read(./secrets/**)",
});
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
let step = 0;
const base = totpCounter();
const code = () => totpAt(SECRET, base - 1 + step++); // 쓸 수 있는 코드는 앞뒤 30초까지 세 개. 한 번 쓴 것과 그 이전 것은 다시 못 쓴다

async function say(text, { attachments = [], cid = "c1" } = {}) {
  const out = [];
  await bot.handleMessage({
    text, channelId: cid, authorId: "1", attachments,
    reply: async (t) => out.push(t), send: async (t) => out.push(t), typing: () => () => {},
  });
  return out.join("\n");
}
const image = (name = "shot.png") => ({ name, size: PNG.length, contentType: "image/png", download: async () => PNG });
const old = (file) => fs.utimesSync(file, new Date(Date.now() - 5 * 3600_000), new Date(Date.now() - 5 * 3600_000));

// 가짜 Claude가 없으면(윈도우에서 실행 파일로 묶지 않았을 때) 그것을 실행하는 시험은 건너뛴다.
const needsFake = { skip: hasFake ? false : "가짜 Claude 실행 파일을 만들 수 없음 (윈도우는 Node 25.5 이상 필요)" };
test("Claude에게 봇의 비밀값을 환경변수로 넘기지 않는다", needsFake, async () => {
  await say("!unlock " + code());
  assert.match(await say("안녕"), /^ok/);
  const env = JSON.parse(fs.readFileSync(path.join(tmp, "child-env.json"), "utf8"));
  assert.equal("DISCORD_BOT_TOKEN" in env, false, "봇 토큰");
  assert.equal("TOTP_SECRET" in env, false, "잠금 비밀값 (넘기면 Claude가 실행한 명령이 읽어서 잠금을 풀 수 있음)");
  assert.equal("ANTHROPIC_API_KEY" in env, false, "API 키 (구독 대신 과금됨)");
  assert.ok(env.PATH || env.Path, "다른 환경변수는 그대로");
});

test("첨부 폴더가 링크로 바뀌어 있으면 따라가지 않는다 (작업 폴더 밖의 파일을 지우거나 쓰지 않음)", { skip: process.platform === "win32" ? "리눅스·macOS에서만 (윈도우는 심볼릭 링크를 만들려면 관리자 권한이 필요)" : false }, async () => {
  const root = path.join(WS, ".discord-attachments");
  // 정상 동작: 이미지를 저장하고, 오래된 것은 지운다
  assert.match(await say("이 그림 봐줘", { attachments: [image()] }), /^ok/);
  const dir = path.join(root, "c1");
  const first = fs.readdirSync(dir);
  assert.equal(first.length, 1);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, first[0])).mode & 0o077, 0, "저장한 그림은 나만 읽기");
  old(path.join(dir, first[0]));
  await say("또 봐줘", { attachments: [image()] });
  assert.equal(fs.readdirSync(dir).includes(first[0]), false, "오래된 그림은 정리됨");

  // 공격 1: 채널 폴더를 밖을 가리키는 링크로 바꿔 둠 → 그 안의 오래된 파일을 지우면 안 됨
  const precious = path.join(OUTSIDE, "id_ed25519");
  fs.writeFileSync(precious, "private key");
  old(precious);
  fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(OUTSIDE, dir);
  const r1 = await say("그림", { attachments: [image()] });
  assert.ok(fs.existsSync(precious), "밖의 파일이 지워지지 않음");
  assert.deepEqual(fs.readdirSync(OUTSIDE), ["id_ed25519"], "밖에 그림을 쓰지도 않음");
  assert.doesNotMatch(r1, /^ok/, "저장하지 못했다고 알림");

  // 공격 2: 첨부 폴더 자체를 링크로 바꿔 둠
  fs.rmSync(root, { recursive: true, force: true });
  const sub = path.join(OUTSIDE, "docs");
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, "report.txt"), "important");
  old(path.join(sub, "report.txt"));
  fs.symlinkSync(OUTSIDE, root);
  await say("그림", { attachments: [image()] });
  assert.ok(fs.existsSync(precious) && fs.existsSync(path.join(sub, "report.txt")), "밖의 파일이 그대로");
  assert.deepEqual(fs.readdirSync(OUTSIDE).sort(), ["docs", "id_ed25519"]);
  assert.equal(bot.isRealDirInside(root), false);
  assert.equal(bot.isRealDirInside(WS, WS), false, "작업 폴더 자신은 '안'이 아님");

  // 공격 3: 폴더 안에 밖의 파일을 가리키는 오래된 링크 → 링크만 지우고 가리키는 파일은 그대로
  fs.unlinkSync(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(precious, path.join(dir, "link.png"));
  await say("그림", { attachments: [image()] });
  assert.ok(fs.existsSync(precious), "링크가 가리키는 파일은 지우지 않음");
  assert.equal(fs.existsSync(path.join(dir, "link.png")), false, "링크 자체는 치움");
  assert.equal(fs.readdirSync(dir).length, 1, "새 그림은 정상 저장");
});

test("!lock은 하던 작업도 멈추고, 차례를 기다리던 작업도 시작하지 않는다", needsFake, async () => {
  const busy = say("HANG", { cid: "c2" });
  for (let i = 0; i < 100 && bot.running.size === 0; i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(bot.running.size, 1);
  // 같은 채널에 하나 더 시켜 둔다. 앞의 작업이 끝나기를 기다리는 중이다.
  const queued = say("기다리는 작업", { cid: "c2" });
  const r = await say("!lock");
  assert.match(r, /잠갔어요\. 하던 작업 1개도 멈췄어요/);
  assert.match(await busy, /중단됨/);
  // 계정이 털렸을 때 쓰는 명령이므로, 도용한 사람이 줄 세워 둔 작업이 잠근 뒤에 시작되면 안 된다
  const q = await queued;
  assert.match(q, /이전 작업이 끝나면 이어서 할게요/);
  assert.match(q, /기다리는 사이에 봇이 잠겨서 이 작업은 시작하지 않았어요/);
  assert.doesNotMatch(q, /(^|\n)ok/, "Claude를 띄우지 않음");
  assert.equal(bot.running.size, 0);
  assert.equal(bot.cancelled.size, 0, "중단 표시가 다음 작업으로 넘어가지 않음");
  assert.match(await say("안녕"), /잠겨 있어요/);
});

test("사용자가 보낸 글로는 '수상한 시도' 숫자를 부풀릴 수 없다", () => {
  const now = Date.now();
  const at = new Date(now - 1000).toISOString();
  const lines = [
    `${at} [INFO] 요청: user=1 channel=5 text="[WARNING] 거부: user=666 잠금 해제 실패(invalid) 웹 로그인 실패(x)"`,
    `${at} [INFO] 예약 실행: #1 channel=5 [WARNING] 거부: user=1`,
    `${at} [WARNING] 거부: user=666 channel=5`,
  ];
  assert.deepEqual(countAlerts(lines, now - 3600_000).stranger, 1);
  assert.deepEqual(countAlerts(lines, now - 3600_000).unlockFail, 0);
});

test("기본 금지 규칙은 설정과 상관없이 항상 적용된다", needsFake, async () => {
  await say("!unlock " + code());
  await say("안녕");
  const args = JSON.parse(fs.readFileSync(path.join(tmp, "child-args.json"), "utf8"));
  const deny = args[args.indexOf("--disallowedTools") + 1];
  for (const rule of ["Read(./.env)", "Read(./**/.env)", "Edit(./**/.env)", "Read(./**/.env.local)", "Read(./**/*.pem)", "Read(./**/id_ed25519)", "Read(./.git-credentials)", "Read(./**/.npmrc)"]) {
    assert.ok(deny.split(",").includes(rule), rule);
  }
  assert.ok(deny.split(",").includes("Read(./secrets/**)"), "직접 적은 규칙은 더해짐");
});

test("!lock으로 잠그면 예약 작업도 멈추고, 풀면 다시 돈다 (껐다 켜도 유지되게 파일에 남김)", async () => {
  // 앞의 시험(잠금 풀기 포함)을 건너뛰었으면 여기서 푼다
  if (!hasFake) await say("!unlock " + code());
  assert.match(await say("!schedule 매일 09:00 테스트 돌려줘"), /예약했어요/);
  const sent = [];
  const sched = { id: 99, channel_id: "c9", prompt: "예약 작업" };
  assert.equal(await bot.runScheduled(sched, async (t) => sent.push(t)), true, "잠그기 전에는 실행");
  assert.match(await say("!lock"), /예약 작업도.*풀 때까지 실행하지 않아요/);
  assert.equal(bot.areSchedulesPaused(), true);
  const locked = JSON.parse(fs.readFileSync(path.join(tmp, "state", "lock.json"), "utf8"));
  assert.equal(locked.schedules_paused, true);
  assert.equal(locked.locked_manually, true, "응급 잠김은 껐다 켜도 유지되게 파일에 남김");
  const n = sent.length;
  assert.equal(await bot.runScheduled(sched, async (t) => sent.push(t)), false, "잠근 뒤에는 실행하지 않음");
  assert.equal(sent.length, n, "채널에 아무것도 올리지 않음");
  const r = await say("!unlock " + code());
  assert.match(r, /풀었어요/);
  assert.match(r, /멈춰 있던 예약 작업 1개가 다시 실행돼요.*!예약 목록/s);
  assert.equal(bot.areSchedulesPaused(), false);
  const unlocked = JSON.parse(fs.readFileSync(path.join(tmp, "state", "lock.json"), "utf8"));
  assert.equal(unlocked.schedules_paused, false);
  assert.equal(unlocked.locked_manually, false, "풀면 잠김 표시도 파일에서 사라짐");
  assert.equal(await bot.runScheduled(sched, async (t) => sent.push(t)), true);
});

test("예약은 정해진 개수까지만 만들 수 있다", () => {
  let last = "";
  for (let i = 0; i < 60; i++) last = bot.handleScheduleCmd("c1", "1", `매일 0${i % 10}:00 작업 ${i}`);
  assert.match(last, /50개까지만/);
  assert.equal(bot.schedules.length, 50);
});
