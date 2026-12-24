// 설정 도우미(npm run setup) 시험: 답을 대본으로 넣어 끝까지 돌려 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { totpAt, totpCounter } from "../security.js";
import {
  applyEnv, checkDiscord, createAsker, describeSettings, envValue, expandHome, inviteUrl, mask, parseIds, parseYesNo, prepareWorkingDir, readEnv, runWizard, saveEnv,
  tokenProblem,
} from "../scripts/setup.js";

// GitHub 비밀값 검사기가 시험용 토큰을 진짜 토큰으로 오인하지 않게 조각을 이어 붙인다
const TOKEN = ["MTIzNDU2Nzg5MDEyMzQ1Njc4OQ", "GaBcDe", "abcdefghijklmnopqrstuvwxyz0123456789AB"].join(".");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "bot-setup-test-"));

/** 대본대로 답하는 가짜 터미널. 함수인 답은 그때까지 나온 화면을 받아 답을 만든다. */
function script(answers) {
  const out = [];
  const asked = [];
  return {
    out,
    asked,
    left: () => answers.length,
    io: {
      say: (t = "") => out.push(t),
      ask: async (q, opt) => {
        asked.push([q, !!opt?.hidden]);
        if (!answers.length) return null;
        const a = answers.shift();
        return typeof a === "function" ? a(out.join("\n")) : a;
      },
    },
  };
}

test("값 검사", () => {
  assert.equal(tokenProblem(TOKEN), "");
  assert.match(tokenProblem(""), /비어/);
  assert.match(tokenProblem("abc def"), /빈칸/);
  assert.match(tokenProblem("그냥글자"), /토큰 꼴이 아니/);
  assert.deepEqual(parseIds("123456789012345678"), { value: "123456789012345678" });
  assert.deepEqual(parseIds(" 123456789012345678, 223456789012345678  123456789012345678 "), { value: "123456789012345678,223456789012345678" });
  assert.match(parseIds("제현").error, /숫자로만/);
  assert.match(parseIds("").error, /하나 이상/);
  assert.deepEqual(parseIds("", { allowEmpty: true }), { value: "" });
  assert.equal(parseYesNo("", true), true);
  assert.equal(parseYesNo("n", true), false);
  assert.equal(parseYesNo("네", false), true);
  assert.equal(parseYesNo("ㅛ", false), true, "한글 자판 상태로 y를 친 경우");
  assert.equal(parseYesNo("글쎄", true), null);
  assert.equal(expandHome("~/work", "/home/me"), path.join("/home/me", "work"));
  assert.equal(expandHome("/abs/work", "/home/me"), "/abs/work");
  assert.equal(mask(TOKEN).includes("abcdefghij"), false, "비밀값은 끝 4자리만");
  assert.match(mask(TOKEN), /^\*{4}89AB \(\d+자\)$/);
  assert.equal(mask(""), "(없음)");
});

test(".env 고쳐 쓰기: 설명과 다른 항목은 그대로", () => {
  const base = "# 설명 줄\nDISCORD_BOT_TOKEN=\nALLOWED_USER_IDS=1\n\n# 모델\nMODEL=opus\n# REMOTE=true 는 주석이라 건드리지 않음\n";
  const out = applyEnv(base, { DISCORD_BOT_TOKEN: TOKEN, ALLOWED_USER_IDS: "123456789012345678", WORKING_DIR: "/home/me/my work", NEW_ONE: "a#b" });
  assert.match(out, /^# 설명 줄\n/);
  assert.match(out, new RegExp(`^DISCORD_BOT_TOKEN=${TOKEN}$`, "m"));
  assert.match(out, /^ALLOWED_USER_IDS=123456789012345678$/m);
  assert.match(out, /^MODEL=opus$/m, "묻지 않은 항목은 그대로");
  assert.match(out, /^# REMOTE=true 는 주석이라 건드리지 않음$/m);
  assert.match(out, /^WORKING_DIR='\/home\/me\/my work'$/m, "빈칸이 있으면 따옴표");
  assert.match(out, /^NEW_ONE='a#b'$/m, "없던 항목은 끝에 덧붙임");
  const back = readEnv(out);
  assert.equal(back.WORKING_DIR, "/home/me/my work");
  assert.equal(back.NEW_ONE, "a#b");
  assert.equal(back.DISCORD_BOT_TOKEN, TOKEN);
  assert.equal(readEnv(applyEnv("", { WORKING_DIR: "C:\\Users\\me\\claude workspace" })).WORKING_DIR, "C:\\Users\\me\\claude workspace", "윈도우 경로도 그대로 읽힘");
  assert.equal(envValue("plain"), "plain");
  assert.equal(envValue(""), "");
  assert.throws(() => envValue("a\nb"), /줄바꿈/);
  assert.equal(applyEnv("A=1\r\nB=2\r\n", { B: "3" }), "A=1\nB=3\n");
});

test("처음 설정: 물음에 답하면 .env가 만들어진다", async () => {
  const botDir = tmp();
  const home = tmp();
  fs.writeFileSync(path.join(botDir, ".env.example"), "# 봇 토큰\nDISCORD_BOT_TOKEN=\nALLOWED_USER_IDS=\nWORKING_DIR=\nREVIEW_MODE=command\nPROGRESS_REPORT_SEC=120\nMODEL=\n");
  const now = Date.now();
  const s = script([
    "잘못된토큰", TOKEN, // 토큰: 한 번 틀리고 다시
    "제현", "123456789012345678", // 사용자 ID: 한 번 틀리고 다시
    "~", "", // 작업 폴더: 홈 폴더 전체는 거부 → 기본값
    "", // 채널 없음
    "10", "60", // 알림 간격: 너무 짧음 → 60
    "", // 검토 방식 기본
    "", // 역할별 이름 끔
    "y", // 코드 잠금 켬
    "000000", // 틀린 코드
    (screen) => totpAt(/키: ([A-Z2-7]+)/.exec(screen)[1], totpCounter(now)), // 화면에 나온 키로 만든 맞는 코드
    "y", // 채팅 승인
    "y", // 다른 기기
    "", // 저장
  ]);
  const updates = await runWizard(s.io, {}, readEnv(fs.readFileSync(path.join(botDir, ".env.example"), "utf8")), { botDir, home, platform: "linux", now: () => now });
  assert.equal(s.left(), 0, "대본을 모두 씀");
  assert.equal(updates.DISCORD_BOT_TOKEN, TOKEN);
  assert.equal(updates.ALLOWED_USER_IDS, "123456789012345678");
  assert.equal(updates.WORKING_DIR, path.join(home, "claude-workspace"));
  assert.equal(updates.PROGRESS_REPORT_SEC, "60");
  assert.equal(updates.REVIEW_MODE, "command");
  assert.equal(updates.PERSONAS, "false");
  assert.match(updates.TOTP_SECRET, /^[A-Z2-7]{32}$/);
  assert.equal(updates.APPROVALS, "true");
  assert.equal(updates.REMOTE, "true");
  const screen = s.out.join("\n");
  assert.equal(screen.includes(TOKEN), false, "토큰을 화면에 다시 보여주지 않음");
  assert.match(screen, /토큰 꼴이 아니에요/);
  assert.ok(screen.includes(`토큰을 받았어요 (${TOKEN.length}자)`), "가려서 받은 토큰이 들어갔는지 길이로 알려줌");
  assert.match(screen, /숫자로만 된/);
  assert.match(screen, /코드가 맞지 않아요/);
  assert.match(screen, /확인됐어요/);
  assert.equal(s.asked.find(([q]) => q.includes("토큰: "))[1], true, "토큰은 가려서 입력받음");
  assert.equal(s.asked.find(([q]) => q.includes("사용자 ID"))[1], false);

  const file = saveEnv(botDir, updates);
  const saved = readEnv(fs.readFileSync(file, "utf8"));
  assert.equal(saved.DISCORD_BOT_TOKEN, TOKEN);
  assert.equal(saved.TOTP_SECRET, updates.TOTP_SECRET);
  assert.equal(saved.REMOTE, "true");
  assert.match(fs.readFileSync(file, "utf8"), /^# 봇 토큰\n/, "예시 파일의 설명을 그대로 가져옴");
  assert.equal(fs.existsSync(path.join(botDir, ".env.bak")), false, "처음이면 백업 없음");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o077, 0, "나만 읽을 수 있게 저장");
});

test("다시 설정: 지금 값을 기본으로 보여주고, 엔터만 치면 그대로", async () => {
  const botDir = tmp();
  const home = tmp();
  const work = path.join(home, "proj");
  const before = `DISCORD_BOT_TOKEN=${TOKEN}\nALLOWED_USER_IDS=123456789012345678\nWORKING_DIR=${work}\nMODEL=sonnet\nTOTP_SECRET=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP\nAPPROVALS=true\nREMOTE=true\nREVIEW_MODE=always\n`;
  fs.writeFileSync(path.join(botDir, ".env"), before);
  const s = script(["", "", "", "", "", "", "", "", "", "", ""]);
  const updates = await runWizard(s.io, readEnv(before), { PROGRESS_REPORT_SEC: "120" }, { botDir, home, platform: "linux" });
  assert.equal("DISCORD_BOT_TOKEN" in updates, false, "토큰은 그대로 두면 건드리지 않음");
  assert.equal("TOTP_SECRET" in updates, false, "잠금 비밀값도 그대로");
  assert.equal(updates.ALLOWED_USER_IDS, "123456789012345678");
  assert.equal(updates.WORKING_DIR, work);
  assert.equal(updates.REVIEW_MODE, "always");
  assert.equal(updates.APPROVALS, "true");
  assert.equal(updates.REMOTE, "true");
  const screen = s.out.join("\n");
  assert.equal(screen.includes(TOKEN), false);
  assert.equal(screen.includes("JBSWY3DPEHPK3PXP"), false, "잠금 비밀값도 화면에 보여주지 않음");
  saveEnv(botDir, updates);
  const after = readEnv(fs.readFileSync(path.join(botDir, ".env"), "utf8"));
  assert.equal(after.DISCORD_BOT_TOKEN, TOKEN);
  assert.equal(after.MODEL, "sonnet", "묻지 않은 항목은 그대로");
  assert.equal(after.TOTP_SECRET, "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP");
  assert.equal(fs.readFileSync(path.join(botDir, ".env.bak"), "utf8"), before, "이전 설정을 백업");
});

test("코드 잠금과 채팅 승인이 없으면 다른 기기 관리는 묻지 않고 끈다", async () => {
  const home = tmp();
  const s = script([TOKEN, "123456789012345678", "", "", "", "", "", "n", "n", ""]);
  const updates = await runWizard(s.io, { REMOTE: "true" }, {}, { botDir: tmp(), home, platform: "linux" });
  assert.equal(updates.REMOTE, "false");
  assert.equal(updates.APPROVALS, "false");
  assert.equal("TOTP_SECRET" in updates, false);
  assert.match(s.out.join("\n"), /둘 다 켜져 있어야/);
  assert.equal(s.asked.some(([q]) => q.includes("다른 기기 관리를 켤까요")), false);
});

test("코드를 세 번 틀리면 잠금을 켜지 않는다 (잠겨서 못 쓰는 일을 막음)", async () => {
  const s = script([TOKEN, "123456789012345678", "", "", "", "", "", "y", "111111", "222222", "333333", "n", ""]);
  const updates = await runWizard(s.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux" });
  assert.equal("TOTP_SECRET" in updates, false);
  assert.match(s.out.join("\n"), /코드 잠금은 켜지 않았어요/);
});

test("저장하지 않거나 중간에 그만두면 아무것도 바꾸지 않는다", async () => {
  const s1 = script([TOKEN, "123456789012345678", "", "", "", "", "", "n", "n", "n"]);
  assert.equal(await runWizard(s1.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux" }), null);
  assert.match(s1.out.join("\n"), /저장하지 않았어요/);
  const s2 = script([TOKEN]); // 입력이 중간에 끊김
  assert.equal(await runWizard(s2.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux" }), null);
  assert.match(s2.out.join("\n"), /아무것도 바뀌지 않았어요/);
});

test("지금 설정 보기: 설명을 붙이고 비밀값은 가린다", () => {
  const text = describeSettings({ DISCORD_BOT_TOKEN: TOKEN, ALLOWED_USER_IDS: "123456789012345678", TOTP_SECRET: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", REMOTE: "true" }, { REVIEW_MODE: "command" });
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes("JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"), false);
  assert.match(text, /DISCORD_BOT_TOKEN = \*{4}89AB/);
  assert.match(text, /ALLOWED_USER_IDS = 123456789012345678\n\s+봇을 쓸 수 있는 사람/);
  assert.match(text, /REVIEW_MODE = command \(기본값\)/);
  assert.match(text, /REMOTE = true\n\s+등록한 다른 기기\(우분투 데스크탑 등\)/);
  assert.match(describeSettings({}, {}), /DISCORD_BOT_TOKEN = \(없음\)/);
});

// ── 처음 설치할 때의 간단 설정과, 디스코드에 미리 물어보는 확인 ──
const ID = "123456789012345678";
const TOKEN_OLD = "AAAAAAAAAAAAAAAAAAAAAAAA.BBBBBB.CCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const okBot = (more = {}) => ({ status: "ok", id: "999000111222333444", name: "시험봇", intent: true, guilds: 1, ...more });

test("간단 설정(처음 설치): 꼭 필요한 네 가지만 묻고, 나머지 항목은 건드리지 않는다", async () => {
  const home = tmp();
  const s = script([TOKEN, ID, "", "n", ""]);
  const updates = await runWizard(s.io, {}, { REVIEW_MODE: "command", PROGRESS_REPORT_SEC: "120" }, { botDir: tmp(), home, platform: "linux", quick: true });
  assert.equal(s.left(), 0, "대본을 모두 씀");
  assert.deepEqual(updates, { DISCORD_BOT_TOKEN: TOKEN, ALLOWED_USER_IDS: ID, WORKING_DIR: path.join(home, "claude-workspace") });
  const screen = s.out.join("\n");
  assert.match(screen, /꼭 필요한 네 가지만 물어볼게요/);
  assert.deepEqual(screen.match(/^\[\d\/\d\] .*$/gm), ["[1/4] 봇 토큰", "[2/4] 봇을 쓸 사람", "[3/4] 작업 폴더", "[4/4] 인증 앱 코드 잠금 (강력 권장)"]);
  assert.equal(s.asked.some(([q]) => /채널 ID|몇 초마다|검토 방식|역할별 이름|채팅 승인|다른 기기/.test(q)), false, "나머지 항목은 묻지 않음");
  assert.match(screen, /나머지 항목은 건드리지 않아요/);
  assert.equal(screen.includes(TOKEN), false);

  // 저장하면 예시 파일의 기본값이 그대로 남는다
  const botDir = tmp();
  fs.writeFileSync(path.join(botDir, ".env.example"), "DISCORD_BOT_TOKEN=\nALLOWED_USER_IDS=\nWORKING_DIR=\nREVIEW_MODE=command\nPROGRESS_REPORT_SEC=120\n");
  const saved = readEnv(fs.readFileSync(saveEnv(botDir, updates), "utf8"));
  assert.equal(saved.REVIEW_MODE, "command");
  assert.equal(saved.PROGRESS_REPORT_SEC, "120");
  assert.equal(saved.DISCORD_BOT_TOKEN, TOKEN);
});

test("간단 설정: 코드 잠금을 켜면 비밀값이 들어가고, 잠금 없이는 못 쓰는 '다른 기기 관리'는 함께 끈다", async () => {
  const now = Date.now();
  const on = script([TOKEN, ID, "", "y", (screen) => totpAt(/키: ([A-Z2-7]+)/.exec(screen)[1], totpCounter(now)), ""]);
  const withLock = await runWizard(on.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, now: () => now });
  assert.match(withLock.TOTP_SECRET, /^[A-Z2-7]{32}$/);
  assert.equal("REMOTE" in withLock, false);

  // 전에 다른 기기 관리를 켜 두었는데 이번에 잠금을 끄면: 그대로 두면 봇이 켜지지 않으므로 함께 끈다
  const before = { DISCORD_BOT_TOKEN: TOKEN, ALLOWED_USER_IDS: ID, TOTP_SECRET: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP", APPROVALS: "true", REMOTE: "true" };
  const off = script(["", "", "", "n", "y", ""]); // 토큰 그대로, ID 그대로, 폴더 기본, 잠금 그대로 두지 않음, 끔, 저장
  const noLock = await runWizard(off.io, before, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true });
  assert.equal(noLock.TOTP_SECRET, "");
  assert.equal(noLock.REMOTE, "false");
  assert.match(off.out.join("\n"), /다른 기기 관리는 코드 잠금이 켜져 있어야 쓸 수 있어서 함께 끕니다/);
});

test("토큰 확인: 디스코드가 거부한 토큰은 다시 받고, 맞으면 봇 이름을 보여준다", async () => {
  const seen = [];
  const discord = async (t) => {
    seen.push(t);
    return t === TOKEN_OLD ? { status: "bad" } : okBot();
  };
  const info = {};
  const s = script([TOKEN_OLD, TOKEN, ID, "", "n", ""]);
  const updates = await runWizard(s.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord, info });
  assert.deepEqual(seen, [TOKEN_OLD, TOKEN]);
  assert.equal(updates.DISCORD_BOT_TOKEN, TOKEN, "거부된 토큰은 저장하지 않음");
  assert.equal(info.bot.name, "시험봇");
  const screen = s.out.join("\n");
  assert.match(screen, /디스코드가 이 토큰을 거부했어요/);
  assert.match(screen, /✓ 토큰이 맞아요\. 봇 이름: 시험봇/);
  assert.equal(screen.includes(TOKEN) || screen.includes(TOKEN_OLD), false, "토큰을 화면에 보여주지 않음");

  // 전에 저장해 둔 토큰을 그대로 쓰겠다고 해도 확인한다 (개발자 포털에서 토큰을 새로 받으면 옛 토큰은 못 쓴다)
  const kept = script(["", TOKEN, "", "", "n", ""]);
  const again = await runWizard(kept.io, { DISCORD_BOT_TOKEN: TOKEN_OLD, ALLOWED_USER_IDS: ID }, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord });
  assert.equal(again.DISCORD_BOT_TOKEN, TOKEN);
  assert.match(kept.out.join("\n"), /디스코드가 이 토큰을 거부했어요/);
});

test("토큰 확인: Message Content Intent가 꺼져 있으면 켜는 법을 알려주고 다시 확인한다", async () => {
  let calls = 0;
  const discord = async () => okBot({ intent: ++calls >= 2 });
  const s = script([TOKEN, "y", ID, "", "n", ""]);
  const updates = await runWizard(s.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord });
  assert.equal(calls, 2, "켰다고 하면 다시 확인");
  assert.equal(updates.DISCORD_BOT_TOKEN, TOKEN);
  const screen = s.out.join("\n");
  assert.match(screen, /Message Content Intent가 꺼져 있어요\. 이대로는 봇이 켜지자마자 꺼집니다\./);
  assert.equal(s.asked.filter(([q]) => q.includes("켰으면 다시 확인할까요?")).length, 1, "켜진 것을 확인한 뒤에는 다시 묻지 않음");

  // 나중에 켜겠다고 하면 그대로 진행한다 (설정은 저장할 수 있어야 한다)
  calls = -10;
  const later = script([TOKEN, "n", ID, "", "n", ""]);
  assert.ok(await runWizard(later.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord }));
  assert.equal(later.left(), 0);
});

test("토큰 확인: 봇이 아직 서버에 없으면 알려주고, 디스코드에 연결하지 못하면 확인 없이 진행한다", async () => {
  const info = {};
  const s = script([TOKEN, ID, "", "n", ""]);
  await runWizard(s.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord: async () => okBot({ guilds: 0 }), info });
  assert.match(s.out.join("\n"), /봇이 아직 어느 서버에도 들어가 있지 않아요\. 저장한 뒤에 초대 주소를 알려 드릴게요/);
  assert.equal(info.bot.guilds, 0);

  const offline = script([TOKEN, ID, "", "n", ""]);
  const updates = await runWizard(offline.io, {}, {}, { botDir: tmp(), home: tmp(), platform: "linux", quick: true, discord: async () => ({ status: "unknown" }) });
  assert.equal(updates.DISCORD_BOT_TOKEN, TOKEN);
  assert.match(offline.out.join("\n"), /디스코드에 연결하지 못해서 토큰이 맞는지는 확인하지 못했어요\. 그대로 진행합니다/);
});

test("봇 초대 주소: 필요한 권한만 담고, 역할별 이름을 쓰면 웹후크 관리가 더해진다", () => {
  const base = 1024 + 2048 + 16384 + 65536; // 채널 보기, 메시지 보내기, 링크 첨부, 메시지 기록 보기
  assert.equal(inviteUrl("999000111222333444"), `https://discord.com/oauth2/authorize?client_id=999000111222333444&scope=bot+applications.commands&permissions=${base}`);
  assert.equal(new URL(inviteUrl("1", { personas: true })).searchParams.get("permissions"), String(base + 2 ** 29));
  assert.equal(new URL(inviteUrl("1")).searchParams.get("scope"), "bot applications.commands", "슬래시 명령어도 함께 등록되게");
  assert.equal(BigInt(base) & 8n, 0n, "관리자 권한(Administrator)은 요청하지 않음");
});

/** 디스코드 흉내: 주소마다 정해 둔 답을 돌려준다. { "/users/@me": [200, {...}] } 꼴. 값이 Error면 연결 실패. */
function fakeDiscord(routes) {
  const calls = [];
  const fetchImpl = async (url, opt) => {
    calls.push({ url, auth: opt.headers.Authorization });
    const r = routes[new URL(url).pathname.replace("/api/v10", "")];
    if (!r || r instanceof Error) throw r ?? new Error("연결 실패");
    return { status: r[0], ok: r[0] >= 200 && r[0] < 300, json: async () => r[1] };
  };
  return { calls, fetchImpl };
}

test("디스코드에 물어보기: 토큰이 맞는지, 인텐트가 켜졌는지, 서버에 들어가 있는지", async () => {
  const good = fakeDiscord({
    "/users/@me": [200, { id: "999000111222333444", username: "시험봇" }],
    "/applications/@me": [200, { flags: 1 << 19 }],
    "/users/@me/guilds": [200, [{ id: "1" }, { id: "2" }]],
  });
  assert.deepEqual(await checkDiscord(TOKEN, good), { status: "ok", id: "999000111222333444", name: "시험봇", intent: true, guilds: 2 });
  assert.ok(good.calls.every((c) => c.url.startsWith("https://discord.com/api/v10/") && c.auth === `Bot ${TOKEN}`), "토큰은 디스코드에만 보낸다");

  const off = fakeDiscord({ "/users/@me": [200, { id: "1", username: "봇" }], "/applications/@me": [200, { flags: 0 }], "/users/@me/guilds": [200, []] });
  assert.deepEqual(await checkDiscord(TOKEN, off), { status: "ok", id: "1", name: "봇", intent: false, guilds: 0 });
  const limited = fakeDiscord({ "/users/@me": [200, { id: "1", username: "봇" }], "/applications/@me": [200, { flags: 1 << 18 }], "/users/@me/guilds": [200, []] });
  assert.equal((await checkDiscord(TOKEN, limited)).intent, true, "서버 100개 미만인 봇의 인텐트 표시(18번 비트)도 켜진 것으로 본다");

  // 덤으로 알아보는 것(인텐트, 서버 수)은 못 읽어도 토큰 확인 결과는 그대로다
  const partial = fakeDiscord({ "/users/@me": [200, { id: "1", username: "봇" }], "/applications/@me": new Error("끊김"), "/users/@me/guilds": [403, null] });
  assert.deepEqual(await checkDiscord(TOKEN, partial), { status: "ok", id: "1", name: "봇", intent: null, guilds: null });

  assert.deepEqual(await checkDiscord(TOKEN, fakeDiscord({ "/users/@me": [401, null] })), { status: "bad" });
  assert.deepEqual(await checkDiscord(TOKEN, fakeDiscord({ "/users/@me": [503, null] })), { status: "unknown" }, "디스코드 쪽 문제를 '틀린 토큰'으로 보지 않음");
  assert.deepEqual(await checkDiscord(TOKEN, fakeDiscord({})), { status: "unknown" });
});

test("작업 폴더 준비: 없으면 만들고 git 저장소로 만든다. 파일이 든 폴더는 물어본 뒤에만", async () => {
  /** git 흉내. repo: 이미 저장소인지, has: git이 있는지, initOk: git init이 되는지 */
  const fakeGit = ({ repo = false, has = true, initOk = true } = {}) => {
    const calls = [];
    const git = (args) => {
      calls.push(args.join(" "));
      if (args[0] === "--version") return { ok: has, out: "" };
      if (args.includes("rev-parse")) return { ok: repo, out: "" };
      if (args[0] === "init") return { ok: initOk, out: initOk ? "" : "fatal: 안 됨\n둘째 줄" };
      return { ok: false, out: "" };
    };
    return { calls, git };
  };
  const inits = (g) => g.calls.filter((c) => c.startsWith("init")).length;

  // 없는 폴더: 만들고 저장소로
  const fresh = path.join(tmp(), "새 작업 폴더");
  let g = fakeGit();
  let s = script([]);
  assert.equal(await prepareWorkingDir(fresh, s.io, g), "init");
  assert.ok(fs.statSync(fresh).isDirectory());
  assert.equal(g.calls.at(-1), `init -q ${fresh}`);
  assert.equal(s.asked.length, 0, "빈 폴더는 묻지 않고 저장소로 만든다");
  assert.match(s.out.join("\n"), /작업 폴더를 만들었어요[^]*git 저장소로 만들었어요/);

  // 이미 저장소: 그대로
  g = fakeGit({ repo: true });
  assert.equal(await prepareWorkingDir(fresh, script([]).io, g), "repo");
  assert.equal(inits(g), 0);

  // 파일이 든 폴더: 물어보고, 싫다고 하면 그대로 둔다
  const used = tmp();
  fs.writeFileSync(path.join(used, "내 파일.txt"), "x");
  g = fakeGit();
  s = script(["n"]);
  assert.equal(await prepareWorkingDir(used, s.io, g), "skipped");
  assert.equal(inits(g), 0);
  assert.match(s.out.join("\n"), /들어 있는 파일은 바뀌지 않아요/);
  g = fakeGit();
  assert.equal(await prepareWorkingDir(used, script([""]).io, g), "init", "엔터만 치면 만든다");
  g = fakeGit();
  assert.equal(await prepareWorkingDir(used, script([]).io, g), "skipped", "입력이 끊기면 만들지 않는다");
  assert.equal(inits(g), 0);

  // git이 없거나, 만들지 못하면 이유를 알려주고 계속한다 (설정 저장은 이미 끝난 뒤다)
  g = fakeGit({ has: false });
  s = script([]);
  assert.equal(await prepareWorkingDir(used, s.io, g), "nogit");
  assert.match(s.out.join("\n"), /git이 없어서/);
  g = fakeGit({ initOk: false });
  s = script(["y"]);
  assert.equal(await prepareWorkingDir(used, s.io, g), "failed");
  assert.match(s.out.join("\n"), /git 저장소로 만들지 못했어요: fatal: 안 됨$/m);
  const blocked = path.join(used, "내 파일.txt", "안쪽"); // 파일 아래에는 폴더를 만들 수 없다
  s = script([]);
  assert.equal(await prepareWorkingDir(blocked, s.io, fakeGit()), "failed");
  assert.match(s.out.join("\n"), /작업 폴더를 만들지 못했어요/);
});

test("설치 도우미가 불렀을 때(--no-next): 저장하지 않고 끝나면 3으로 알린다", () => {
  // 입력이 없으니 첫 물음에서 끝난다. 아무것도 저장하지 않고, 디스코드에도 물어보지 않는다.
  const run = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "scripts", "setup.js"), ...args], { input: "", encoding: "utf8", timeout: 60_000 });
  const fromHelper = run("--no-next");
  assert.equal(fromHelper.status, 3, fromHelper.stderr);
  assert.match(fromHelper.stdout, /입력이 끝나서 그만둡니다\. 아무것도 바뀌지 않았어요\./);
  assert.equal(run().status, 0, "직접 실행했을 때는 오류로 치지 않는다");
});

test(".env 고쳐 쓰기: 같은 항목이 두 번 적혀 있으면 모두 고친다 (봇은 마지막 것을 읽는다)", () => {
  const out = applyEnv("TOTP_SECRET=\nMODEL=opus\nTOTP_SECRET=\n", { TOTP_SECRET: "JBSWY3DPEHPK3PXP" });
  assert.equal(readEnv(out).TOTP_SECRET, "JBSWY3DPEHPK3PXP");
  assert.equal(readEnv(out).MODEL, "opus");
});

test(".env 고쳐 쓰기: 작은따옴표가 든 윈도우 경로도 그대로 읽힌다", () => {
  const dir = "C:\\Users\\O'Brien\\new work";
  assert.equal(readEnv(applyEnv("", { WORKING_DIR: dir })).WORKING_DIR, dir);
});

test("토큰을 받은 뒤 위쪽 화살표를 눌러도 토큰이 화면에 다시 나오지 않는다", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode: () => input });
  Object.assign(output, { isTTY: true, columns: 80 });
  let screen = "";
  output.on("data", (d) => (screen += d));
  const io = createAsker(input, output);
  const token = io.ask("토큰: ", { hidden: true });
  input.write(`${TOKEN}\r`);
  assert.equal(await token, TOKEN);
  const id = io.ask("사용자 ID: ");
  input.write("\x1b[A");
  await new Promise((r) => setTimeout(r, 50));
  input.write("\r");
  await id;
  io.close();
  assert.equal(screen.includes(TOKEN), false);
});
