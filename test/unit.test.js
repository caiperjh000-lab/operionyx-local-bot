// Claude Code나 디스코드 없이 돌아가는 단위 시험: npm test
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-test-"));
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

test("예약 문장 해석", () => {
  assert.deepEqual(bot.parseSchedule("09:00 테스트 돌려"), { days: [0, 1, 2, 3, 4, 5, 6], time: "09:00", prompt: "테스트 돌려" });
  assert.deepEqual(bot.parseSchedule("평일 9:30 빌드해"), { days: [0, 1, 2, 3, 4], time: "09:30", prompt: "빌드해" });
  assert.deepEqual(bot.parseSchedule("월,수,금 18:00 정리"), { days: [0, 2, 4], time: "18:00", prompt: "정리" });
  assert.deepEqual(bot.parseSchedule("주말 23:59 !review 리팩터  해줘").prompt, "!review 리팩터  해줘");
  assert.equal(bot.parseSchedule("주말 25:00 x"), null);
  assert.equal(bot.parseSchedule("매일 07:05"), null);
  assert.equal(bot.parseSchedule("아무말"), null);
});

test("도구 목록 나누기", () => {
  assert.deepEqual(bot.splitTools("Read, Edit,Bash(git diff *),Bash(a, b)"), ["Read", "Edit", "Bash(git diff *)", "Bash(a, b)"]);
  assert.equal(bot.baseTools("Read,Bash(git diff *),Bash(npm test *),Glob"), "Read,Bash,Glob");
});

test("판정 읽기", () => {
  assert.equal(bot.verdict("VERDICT: APPROVED\n수정\nVERDICT: CHANGES_REQUESTED"), "CHANGES_REQUESTED");
  assert.equal(bot.verdict("결론 없음"), "UNKNOWN");
  assert.equal(bot.rulingOf("이유\nRULING: FIX"), "FIX");
  assert.equal(bot.rulingOf("RULING:ESCALATE"), "ESCALATE");
});

test("시간대 계산", () => {
  // 2026-11-23 15:30 UTC = 2026-11-24 00:30 서울 (화요일)
  assert.deepEqual(bot.nowParts(new Date("2026-11-23T15:30:00Z")), { date: "2026-11-24", hm: "00:30", weekday: 1 });
  // 일요일
  assert.equal(bot.nowParts(new Date("2026-11-22T03:00:00Z")).weekday, 6);
  assert.equal(bot.daysBefore("2026-03-01", 1), "2026-02-28");
  assert.equal(bot.daysBefore("2026-01-05", 30), "2025-12-06");
});

test("예약 등록·발동·삭제", () => {
  const cid = "123456789012345678901"; // 숫자로 바꾸면 깨지는 길이의 ID
  assert.match(bot.handleScheduleCmd(cid, "1", "평일 09:00 점검해"), /예약했어요/);
  assert.match(String(bot.handleScheduleCmd(cid, "1", "list")), /평일 09:00/);
  assert.equal(bot.handleScheduleCmd("999", "1", "list"), "예약된 작업이 없어요.");
  // 화요일 09:00 서울 = 00:00 UTC
  const at = new Date("2026-11-24T00:00:10Z");
  assert.equal(bot.dueSchedules(at).length, 1);
  assert.equal(bot.dueSchedules(at).length, 0, "같은 날 두 번 실행되지 않음");
  assert.equal(bot.dueSchedules(new Date("2026-11-28T00:00:10Z")).length, 0, "토요일은 평일이 아님");
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, "state", "schedules.json"), "utf8"));
  assert.equal(saved[0].channel_id, cid, "채널 ID가 문자열 그대로 저장됨");
  assert.equal(bot.handleScheduleCmd(cid, "1", "del 1"), "🗑️ 삭제했어요.");
  assert.equal(bot.handleScheduleCmd(cid, "1", "del 1"), "해당 번호가 없어요.");
});

test("예약: '오늘 실행함' 기록을 저장하지 못해도 오늘 치는 실행한다", () => {
  const cid = "save-fail";
  assert.match(bot.handleScheduleCmd(cid, "1", "매일 10:00 백업해"), /예약했어요/);
  // 저장이 실패하게 만든다: 저장할 때 쓰는 임시 파일 자리에 폴더를 둔다
  const blocker = path.join(tmp, "state", "schedules.tmp");
  fs.mkdirSync(blocker);
  let due = [];
  try {
    due = bot.dueSchedules(new Date("2026-11-25T01:00:10Z")); // 서울 10:00
    assert.equal(due.length, 1, "저장에 실패했다고 그날 예약이 사라지지 않음");
    assert.equal(due[0].prompt, "백업해");
    assert.equal(bot.dueSchedules(new Date("2026-11-25T01:00:40Z")).length, 0, "그래도 같은 날 두 번 실행되지는 않음");
  } finally {
    fs.rmSync(blocker, { recursive: true, force: true });
  }
  assert.equal(bot.handleScheduleCmd(cid, "1", `del ${due[0]?.id}`), "🗑️ 삭제했어요.");
});

test("직접 켰는지 알아보기: 'node bot'처럼 확장자 없이 켜도 알아본다", () => {
  const repo = path.resolve(import.meta.dirname, "..");
  assert.equal(bot.isMainModule([path.join(repo, "bot.js")]), true);
  assert.equal(bot.isMainModule([path.join(repo, "bot")]), true, "확장자 없이 (예전에는 아무 말 없이 바로 끝났음)");
  assert.equal(bot.isMainModule([undefined, path.join(repo, "bot.js")]), true, "pm2가 알려주는 경로");
  assert.equal(bot.isMainModule([path.join(repo, "ui.js")]), false, "다른 파일");
  assert.equal(bot.isMainModule([path.join(repo, "없는 파일")]), false);
  assert.equal(bot.isMainModule([undefined, ""]), false);
  assert.equal(bot.isMainModule(), false, "시험에서 불러온 것은 직접 켠 것이 아님");
});

test("메시지 나누기", () => {
  assert.deepEqual(bot.chunk(""), [""]);
  assert.deepEqual(bot.chunk("abcdef", 4), ["abcd", "ef"]);
  const parts = bot.chunk("ab😀cd", 3);
  assert.equal(parts.join(""), "ab😀cd");
  assert.ok(parts.every((p) => !/[\uD800-\uDBFF]$/.test(p)), "이모지가 쪼개지지 않음");
});

test("기타", () => {
  assert.equal(bot.fmtK(999), "999");
  assert.equal(bot.fmtK(12345), "12.3k");
  assert.deepEqual(bot.shellSplit(`--a "b c" 'd e' f`), ["--a", "b c", "d e", "f"]);
});

test("첨부 종류 판별", () => {
  assert.equal(bot.classifyAttachment({ name: "shot.PNG", contentType: "image/png" }), "image");
  assert.equal(bot.classifyAttachment({ name: "a.jpeg", contentType: null }), "image");
  assert.equal(bot.classifyAttachment({ name: "voice-message.ogg", contentType: "audio/ogg" }), null, "음성은 처리하지 않음");
  assert.equal(bot.classifyAttachment({ name: "memo.m4a", contentType: "audio/mp4" }), null);
  assert.equal(bot.classifyAttachment({ name: "run.exe", contentType: "application/octet-stream" }), null);
  assert.equal(bot.classifyAttachment({ name: "notes.txt", contentType: "text/plain" }), null);
  assert.equal(bot.classifyAttachment({ name: "fake.png", contentType: "application/zip" }), null, "확장자와 종류가 다르면 거부");
});

test("파일 이름 정리", () => {
  assert.equal(bot.safeName("../../etc/passwd"), "passwd");
  assert.equal(bot.safeName("C:\\Users\\me\\사진 1.png"), "___1.png");
  assert.equal(bot.safeName(".env"), "_env");
  assert.equal(bot.safeName("a b;rm -rf.png"), "a_b_rm_-rf.png");
  assert.equal(bot.safeName(""), "file");
});

test("이미지 내용 확인", () => {
  assert.equal(bot.sniffImage(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), "png");
  assert.equal(bot.sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(bot.sniffImage(Buffer.from("GIF89a....")), "gif");
  assert.equal(bot.sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "webp");
  assert.equal(bot.sniffImage(Buffer.from("#!/bin/sh\nrm -rf /")), null);
  assert.equal(bot.sniffImage(Buffer.alloc(0)), null);
});

test("첨부 주소 확인", () => {
  assert.equal(bot.isDiscordAttachmentUrl("https://cdn.discordapp.com/attachments/1/2/a.png?ex=1"), true);
  assert.equal(bot.isDiscordAttachmentUrl("https://media.discordapp.net/attachments/1/2/a.png"), true);
  assert.equal(bot.isDiscordAttachmentUrl("http://cdn.discordapp.com/attachments/1/2/a.png"), false, "https가 아니면 거부");
  assert.equal(bot.isDiscordAttachmentUrl("https://cdn.discordapp.com.evil.example/a.png"), false);
  assert.equal(bot.isDiscordAttachmentUrl("https://evil.example/cdn.discordapp.com/a.png"), false);
  assert.equal(bot.isDiscordAttachmentUrl("file:///etc/passwd"), false);
  assert.equal(bot.isDiscordAttachmentUrl("not a url"), false);
});

test("오너에게 알려줄 셸 허용 범위", () => {
  assert.match(bot.shellScopeText("Read,Edit,Write,Glob,Grep"), /셸 명령을 쓸 수 없다/);
  assert.match(bot.shellScopeText("Read,Bash"), /모든 명령을 실행할 수 있다/);
  const t = bot.shellScopeText("Read,Edit,Bash(npm install *),Bash(npm test),Bash(git commit -m *)");
  assert.match(t, /npm install \* , npm test , git commit -m \*/);
  assert.match(t, /셸 전체가 막힌 것이 아니니/);
});

test("채팅 승인을 켰을 때의 셸 안내", () => {
  const t = bot.shellScopeText("Read,Edit,Bash(npm test)", true);
  assert.match(t, /바로 실행되는 명령은 다음과 같다 → npm test/);
  assert.match(t, /사용자에게 승인 요청이 가고/);
  assert.match(bot.shellScopeText("Read,Edit", true), /바로 실행되는 명령은 없다/);
  assert.match(bot.shellScopeText("Read,Bash", true), /모든 명령을 실행할 수 있다/);
});

test("진행 상황 한 줄 표시", () => {
  assert.equal(bot.describeTool("Bash", { command: "npm test\n  --watch" }), "실행: npm test --watch");
  assert.equal(bot.describeTool("Read", { file_path: path.join(bot.WORKING_DIR, "src", "a.js") }), `읽기: ${path.join("src", "a.js")}`);
  assert.equal(bot.describeTool("Read", { file_path: "/etc/passwd" }), "읽기: /etc/passwd", "작업 폴더 밖은 전체 경로");
  assert.equal(bot.describeTool("Edit", { file_path: "b.js" }), "수정: b.js");
  assert.equal(bot.describeTool("Grep", { pattern: "a`b" }), "검색: a'b", "백틱은 바꿔서 표시");
  assert.equal(bot.describeTool("mcp__x__y", {}), "mcp__x__y");
  assert.equal(bot.describeTool("Bash", undefined), "실행: ");
  assert.ok(bot.describeTool("Bash", { command: "x".repeat(500) }).length <= 95);
});

test("승인 요청 문구", () => {
  const fence = "`".repeat(3);
  const t = bot.approvalText("Bash", { command: "pip install requests", description: "Install requests" }, 300);
  assert.match(t, /승인 요청/);
  assert.ok(t.includes(`${fence}\npip install requests\n${fence}`), "명령 전체를 코드 블록으로");
  assert.match(t, /설명: Install requests/);
  assert.match(t, /5분 안에/);
  // 명령 안에 코드 블록 표시가 있어도 블록이 깨지지 않게
  assert.equal(bot.approvalText("Bash", { command: `echo ${fence} hi` }, 60).split(fence).length, 3);
  // 다 보여줄 수 없는 긴 요청은 묻지 않음
  assert.equal(bot.approvalText("Bash", { command: "x".repeat(1501) }), null);
  assert.equal(bot.approvalText("Write", { file_path: "a", content: "y".repeat(3000) }), null);
  assert.match(bot.approvalText("Read", { file_path: "/etc/hosts" }, 30), /\/etc\/hosts[\s\S]*30초 안에/);
});

test("진행 상황 메시지는 하나만 올리고 고친다", async () => {
  const ev = [];
  // 상태는 카드로 온다. 카드를 쓸 수 없는 곳에 올리는 글(String)로 확인한다
  const ui = { status: async (t) => (ev.push(["status", String(t)]), { edit: async (x) => ev.push(["edit", String(x)]), remove: async () => ev.push(["remove"]) }) };
  const p = bot.makeProgress(ui, { interval: 30 });
  p.step("하나");
  await new Promise((r) => setTimeout(r, 15));
  for (let i = 0; i < 8; i++) p.step(`단계${i}`);
  await new Promise((r) => setTimeout(r, 80));
  await p.done();
  p.step("끝난 뒤"); // 끝난 뒤에는 아무것도 올리지 않음
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(ev.map((e) => e[0]), ["status", "edit", "remove"]);
  assert.match(ev[0][1], /1단계[\s\S]*하나/);
  assert.match(ev[1][1], /9단계/);
  assert.equal(ev[1][1].split("\n").length, 6, "최근 5단계만");
  // 도구를 한 번도 안 썼으면 올리지도 지우지도 않음
  const ev2 = [];
  await bot.makeProgress({ status: async () => ev2.push(1) }).done();
  assert.equal(ev2.length, 0);
});

test("진행 카드의 첫 표시는 firstAfterMs만큼 기다린다", async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ev = [];
  const ui = { status: async (t) => (ev.push(String(t)), { edit: async (x) => ev.push(String(x)), remove: async () => {} }) };
  const p = bot.makeProgress(ui, { interval: 10, reportEvery: 0, firstAfterMs: 80 });
  p.step("읽기: a.js");
  await wait(30);
  assert.equal(ev.length, 0, "지연 시간이 지나기 전에는 카드가 없음");
  await wait(90);
  assert.equal(ev.length, 1, "지연이 지난 뒤에야 첫 표시");
  p.step("실행: b");
  await wait(30);
  assert.equal(ev.length, 2, "첫 표시 뒤에는 간격대로 고침");
  await p.done();
  // 짧게 끝나는 작업은 지연이 지나기 전에 끝나므로 카드가 아예 안 뜸
  const ev2 = [];
  const q = bot.makeProgress({ status: async (t) => ev2.push(t) }, { interval: 10, reportEvery: 0, firstAfterMs: 500 });
  q.step("읽기: c.js");
  await wait(30);
  await q.done();
  assert.equal(ev2.length, 0, "짧은 작업에는 카드가 안 뜸");
});

test("재검토의 진전 여부 읽기", () => {
  assert.equal(bot.progressOf("1. 해결됨\nPROGRESS: YES\nVERDICT: CHANGES_REQUESTED"), "YES");
  assert.equal(bot.progressOf("PROGRESS: YES 또는 NO 중에서...\n남음\nPROGRESS: NO\nVERDICT: CHANGES_REQUESTED"), "NO", "마지막 것을 읽음");
  assert.equal(bot.progressOf("VERDICT: CHANGES_REQUESTED"), "UNKNOWN", "없으면 진전 없음으로 단정하지 않음");
  assert.equal(bot.verdict("PROGRESS: NO\nVERDICT: CHANGES_REQUESTED"), "CHANGES_REQUESTED");
});

test("중재 조건 읽기", () => {
  assert.deepEqual([...bot.parseArbiterWhen("no_progress,rebuttal,loop")].sort(), ["loop", "no_progress", "rebuttal"]);
  assert.deepEqual([...bot.parseArbiterWhen(" 진전없음 , 반박 ")].sort(), ["no_progress", "rebuttal"]);
  assert.deepEqual([...bot.parseArbiterWhen("진전 없음, 되돌아감, LOOP")].sort(), ["loop", "no_progress"]);
  assert.equal(bot.parseArbiterWhen("").size, 0, "비우면 안전 상한만");
  assert.throws(() => bot.parseArbiterWhen("no_progress,아무거나"), /아무거나/);
});

test("검토가 끝났을 때 완료·미완료를 구분", () => {
  for (const c of ["approved", "accepted", "fixed"]) assert.match(bot.outcomeLine(c), /^✅ \*\*작업 완료\*\*/, c);
  for (const c of ["escalated", "no_ruling", "no_arbiter", "not_fixed", "fix_failed", "unverified", "unchecked", "owner_failed", "review_failed"]) {
    assert.doesNotMatch(bot.outcomeLine(c), /작업 완료/, `${c}는 완료라고 하면 안 됨`);
    assert.match(bot.outcomeLine(c), /미완료|확인 안 됨/, c);
  }
  assert.equal(bot.outcomeLine(""), "", "검토를 생략했으면 아무 말도 덧붙이지 않음");
});

test("작업이 길어지면 작업 진행 상황을 새 메시지로 올린다", async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ev = [];
  const ui = {
    status: async (t) => (ev.push(["status", t]), { edit: async (x) => ev.push(["edit", x]), remove: async () => ev.push(["remove"]) }),
    report: async (t) => ev.push(["report", t]),
  };
  const p = bot.makeProgress(ui, { interval: 10, reportEvery: 60 });
  p.say("테스트를 `돌려`\n보겠습니다");
  p.step("수정: a.js");
  p.step("실행: npm test");
  await wait(80);
  const first = ev.find((e) => e[0] === "report");
  assert.ok(first, "간격이 지나면 보고");
  assert.match(first[1], /작업 진행 상황.*2단계/);
  assert.match(first[1], /> 테스트를 '돌려' 보겠습니다/, "Claude의 중간 설명을 한 줄로");
  assert.match(first[1], /최근 한 일: 수정: a\.js · 실행: npm test/);
  // 보고 뒤에 상태 메시지를 지우고 아래에 다시 올림
  const kinds = ev.map((e) => e[0]);
  const at = kinds.indexOf("report");
  assert.deepEqual(kinds.slice(at, at + 3), ["report", "remove", "status"]);
  // 새 단계가 없으면 같은 내용을 되풀이하지 않고 '계속하고 있다'고만 알림
  await wait(70);
  const reports = ev.filter((e) => e[0] === "report");
  assert.ok(reports.length >= 2);
  assert.match(reports.at(-1)[1], /새 단계 없이 같은 작업을 계속/);
  // 승인을 기다리는 동안에는 보고하지 않음
  p.hold(true);
  const n = ev.filter((e) => e[0] === "report").length;
  await wait(140);
  assert.equal(ev.filter((e) => e[0] === "report").length, n);
  p.hold(false);
  await p.done();
  const m = ev.filter((e) => e[0] === "report").length;
  await wait(140);
  assert.equal(ev.filter((e) => e[0] === "report").length, m, "끝난 뒤에는 보고하지 않음");
  assert.equal(ev.at(-1)[0], "remove", "끝나면 상태 메시지를 지움");
  // 금방 끝나는 작업은 보고가 없음
  const ev2 = [];
  const q = bot.makeProgress({ status: ui.status, report: async (t) => ev2.push(t) }, { interval: 10, reportEvery: 500 });
  q.step("읽기: a");
  await wait(30);
  await q.done();
  assert.equal(ev2.length, 0);
  // 보고 수단이 없거나 간격이 0이면 보고하지 않음
  const r = bot.makeProgress({ status: ui.status }, { interval: 10, reportEvery: 20 });
  r.step("x");
  await wait(60);
  await r.done();
});

test("리뷰어·중재자가 일하는 동안의 상태 표시와 첫 마디", async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const ev = [];
  const ui = {
    status: async (t) => (ev.push(["status", String(t)]), { edit: async () => {}, remove: async () => ev.push(["remove"]) }),
    intro: async (t, who) => ev.push(["intro", t, who]),
  };
  const p = bot.makeProgress(ui, { interval: 10, reportEvery: 0, who: "reviewer" });
  p.intro("  실제 파일로 확인하겠습니다.  ");
  p.step("읽기: a.js");
  await wait(40);
  await p.done();
  assert.deepEqual(ev[0], ["intro", "실제 파일로 확인하겠습니다.", "reviewer"], "첫 마디가 상태 메시지보다 먼저, 누구의 말인지와 함께");
  assert.match(ev[1][1], /리뷰어 검토 중/);
  const ev2 = [];
  const q = bot.makeProgress({ status: async (t) => (ev2.push(String(t)), { edit: async () => {}, remove: async () => {} }) }, { interval: 10, reportEvery: 0, who: "arbiter" });
  q.intro("첫 마디 수단이 없으면 조용히 넘어감");
  q.step("읽기: b.js");
  await wait(40);
  await q.done();
  assert.match(ev2[0], /중재자 확인 중/);
  const ev3 = [];
  const o = bot.makeProgress({ status: async (t) => (ev3.push(String(t)), { edit: async () => {}, remove: async () => {} }) }, { interval: 10, reportEvery: 0 });
  o.step("읽기: c.js");
  await wait(40);
  await o.done();
  assert.match(ev3[0], /^⚙️ \*\*작업 중\*\*/, "오너는 그냥 '작업 중'");
});
