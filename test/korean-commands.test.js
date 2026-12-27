// 한국어 느낌표 명령어와 슬래시(/) 명령어: 디스코드 없이 확인
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-ko-"));
fs.mkdirSync(path.join(tmp, "ws"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  REMOTE: "false",
  // .env의 서버 관리자 목록이 시험에 안 새게 빈 값으로 (비우면 ALLOWED_USER_IDS를 그대로 씀 → 시험 사용자 "1"이 관리자가 됨)
  SERVER_ADMIN_USER_IDS: "",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

test("한국어 느낌표 명령을 영어 명령으로 바꾼다", () => {
  const n = bot.normalizeCommand;
  assert.equal(n("!도움말"), "!help");
  assert.equal(n("!검토 로그인 고쳐줘"), "!review 로그인 고쳐줘");
  assert.equal(n("!검토"), "!review");
  assert.equal(n("!상태"), "!status");
  assert.equal(n("!모델"), "!model");
  // ! 뒤에 띄어쓰기가 있어도 명령어 인식 (실제 발생: "! 잠금해제"로 잠금에서 못 나온 사례)
  assert.equal(n("! 잠금해제 123456"), "!unlock 123456");
  assert.equal(n("! 상태"), "!status");
  assert.equal(n("!중단"), "!cancel");
  assert.equal(n("!취소"), "!cancel");
  assert.equal(n("!사용량"), "!usage");
  assert.equal(n("!맥락"), "!context");
  assert.equal(n("!요약 결정사항은 남겨"), "!compact 결정사항은 남겨");
  assert.equal(n("!초기화"), "!reset");
  assert.equal(n("!초기화 전체"), "!reset all");
  assert.equal(n("!예약 평일 09:00 !검토 점검해"), "!schedule 평일 09:00 !검토 점검해");
  assert.equal(n("!예약 목록"), "!schedule list");
  assert.equal(n("!예약 삭제 3"), "!schedule del 3");
  assert.equal(n("!시스템"), "!system");
  assert.equal(n("!보안"), "!security");
  assert.equal(n("!잠금해제 123456"), "!unlock 123456");
  assert.equal(n("!잠금"), "!lock");
  assert.equal(n("!기기"), "!hosts");
  assert.equal(n("!기기 추가 서버 me@1.2.3.4"), "!host add 서버 me@1.2.3.4");
  assert.equal(n("!기기 삭제 서버"), "!host del 서버");
  // 학습 명령
  assert.equal(n("!학습"), "!learn");
  assert.equal(n("!학습 금지어 시발"), "!learn word 시발");
  assert.equal(n("!학습 적용 전체"), "!learn apply 전체");
  assert.equal(n("!학습 자료 추가 제목 | 내용"), "!learn doc 추가 제목 | 내용");
  assert.equal(n("!학습 자료 공개 1"), "!learn doc 공개 1");
  assert.equal(n("!학습 동기화"), "!learn sync");
  assert.equal(n("!학습 취향 존댓말로"), "!learn pref 존댓말로");
  assert.equal(n("!학습 URL https://example.com/a"), "!learn url https://example.com/a");
  assert.equal(n("!학습 찾기 조선"), "!learn search 조선");
  assert.equal(n("!학습 정정 수도는 서울"), "!learn fix 수도는 서울");
  assert.equal(n("!학습 복습"), "!learn review");
  assert.equal(n("!학습 내보내기"), "!learn export");
  assert.equal(n("!학습 웹 오늘 환율"), "!learn web 오늘 환율");
  assert.equal(n("!학습 웹 공개 최신 AI 뉴스"), "!learn web 공개 최신 AI 뉴스");
  assert.equal(n("!학습 주제 추가 공개 1시간 최신 환율"), "!learn topic 추가 공개 1시간 최신 환율");
  assert.equal(n("!학습 주제 목록"), "!learn topic 목록");
  assert.equal(n("!학습 활동"), "!learn activity");
  assert.equal(n("!금지어 추가 시발"), "!banword add 시발");
  assert.equal(n("!차단도메인 삭제 bad.example"), "!bandomain del bad.example");
  assert.equal(n("!지식 추가 규칙 | 존중"), "!knowledge add 규칙 | 존중");
  assert.equal(n("!지식 찾기 규칙"), "!knowledge find 규칙");
  // 자율 학습
  assert.equal(n("!학습 자율"), "!learn autonomy");
  assert.equal(n("!학습 자율 켜기"), "!learn autonomy 켜기");
  assert.equal(n("!학습 자율 끄기"), "!learn autonomy 끄기");
  assert.equal(n("!학습 자율 지금"), "!learn autonomy 지금");
  assert.equal(n("!자율 상태"), "!learn autonomy 상태");
});

test("해당 없는 글은 그대로 둔다", () => {
  const n = bot.normalizeCommand;
  assert.equal(n("검토해줘"), "검토해줘");
  assert.equal(n("!review 그대로"), "!review 그대로");
  assert.equal(n("!검토해줘"), "!검토해줘", "명령 뒤에 띄어쓰기가 없으면 다른 단어");
  assert.equal(n("!constructor"), "!constructor", "객체 기본 속성 이름에 걸리지 않음");
  assert.equal(n("오늘 !상태 어때"), "오늘 !상태 어때", "글 중간의 명령은 바꾸지 않음");
});

test("한국어 명령이 실제로 동작한다", async () => {
  const send = async (text) => {
    const out = [];
    await bot.handleMessage({
      text, channelId: "ko-1", authorId: "1", attachments: [],
      reply: async (t) => void out.push(String(t)), send: async (t) => void out.push(String(t)), typing: () => () => {},
    });
    return out.join("\n");
  };
  const help = await send("!도움말");
  for (const k of ["!검토", "!예약", "!상태", "!중단", "!초기화", "/"]) assert.ok(help.includes(k), `도움말에 ${k}`);
  assert.match(await send("!상태"), /작업 폴더/);
  assert.equal(await send("!예약 목록"), "예약된 작업이 없어요.");
  assert.match(await send("!중단"), /실행 중인 작업이 없어요/);
  const autonomy = await send("!학습 자율");
  assert.match(autonomy, /자율 학습\(v1\)/);
  assert.match(autonomy, /!학습 자율 켜기/);
  assert.match(await send("!모델"), /현재 모델/, "!모델도 실제로 동작한다");
});

test("!모델: 설정 모델과 서버 확인 결과를 카드로 보여준다", async () => {
  assert.equal(bot.slashToText("모델", () => ""), "!model");
  assert.ok(bot.slashCommands().some((c) => c.name === "모델"), "슬래시 명령에도 등록한다");
  if (bot.AGENT_BACKEND !== "local") return; // 로컬 백엔드일 때만 서버 확인까지 본다
  const real = globalThis.fetch;
  const text = (card) => card.fields.map((f) => `${f.name} ${f.value}`).join("\n");
  try {
    // 서버가 설정 모델이 실제로 올라와 있다고 답하는 경우
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: bot.LOCAL_MODEL, status: { value: "loaded" }, context_length: 262144 }] }) });
    const ok = text(await bot.modelReport());
    assert.ok(ok.includes(bot.LOCAL_MODEL), `설정 모델이 보여야 함: ${ok}`);
    assert.ok(ok.includes("확인됨"), `서버 확인이 성공해야 함: ${ok}`);
    assert.ok(ok.includes("262.1k"), `컨텍스트 길이를 보여야 함: ${ok}`);

    // 서버에 설정 모델이 없는 경우
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: "other-model" }] }) });
    const mismatch = text(await bot.modelReport());
    assert.ok(mismatch.includes("없어요") && mismatch.includes("other-model"), `없는 모델과 올려둔 목록을 알려야 함: ${mismatch}`);

    // 서버 연결이 안 되는 경우
    globalThis.fetch = async () => { throw new Error("ECONNREFUSED"); };
    const down = text(await bot.modelReport());
    assert.ok(down.includes("연결 실패"), `연결 실패를 알려야 함: ${down}`);
  } finally {
    globalThis.fetch = real;
  }
});

// 디스코드의 슬래시 명령 규칙: https://discord.com/developers/docs/interactions/application-commands
const NAME = /^[-_'\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;
function checkOptions(opts, where) {
  assert.ok(opts.length <= 25, `${where}: 선택 항목 25개 이하`);
  assert.equal(new Set(opts.map((o) => o.name)).size, opts.length, `${where}: 이름이 겹치지 않음`);
  let optionalSeen = false;
  for (const o of opts) {
    assert.match(o.name, NAME, `${where}/${o.name}: 이름 모양`);
    assert.equal(o.name, o.name.toLowerCase(), `${where}/${o.name}: 소문자`);
    assert.ok(o.description.length >= 1 && o.description.length <= 100, `${where}/${o.name}: 설명 1~100자`);
    if (o.type === 1) checkOptions(o.options || [], `${where}/${o.name}`);
    else {
      if (o.required) assert.equal(optionalSeen, false, `${where}/${o.name}: 필수 항목은 선택 항목보다 앞에`);
      else optionalSeen = true;
    }
    for (const c of o.choices || []) assert.ok(c.name.length <= 100 && String(c.value).length >= 1, `${where}/${o.name}: 선택지`);
  }
}

test("슬래시 명령어는 디스코드 규칙에 맞는 한국어 이름과 설명을 가진다", () => {
  for (const flags of [{ totp: false, remote: false }, { totp: true, remote: true }]) {
    const cmds = bot.slashCommands(flags);
    assert.ok(cmds.length <= 100);
    assert.equal(new Set(cmds.map((c) => c.name)).size, cmds.length, "명령 이름이 겹치지 않음");
    for (const c of cmds) {
      assert.match(c.name, NAME, c.name);
      assert.match(c.name, /[가-힣]/, `${c.name}: 한국어 이름`);
      assert.ok(c.description.length >= 1 && c.description.length <= 100, `${c.name}: 설명 1~100자`);
      assert.match(c.description, /[가-힣]/, `${c.name}: 한국어 설명`);
      checkOptions(c.options || [], c.name);
    }
  }
  const names = (f) => bot.slashCommands(f).map((c) => c.name);
  assert.ok(!names({ totp: false }).includes("잠금해제"), "코드 잠금을 안 쓰면 잠금 명령은 숨김");
  assert.ok(names({ totp: true }).includes("잠금해제"));
  assert.ok(!names({ remote: false }).includes("기기"));
});

test("고른 슬래시 명령을 같은 뜻의 명령으로 바꾼다", () => {
  const t = (name, values = {}, sub = null) => bot.slashToText(name, (k) => values[k] ?? "", sub);
  assert.equal(t("도움말"), "!help");
  assert.equal(t("작업", { 내용: " 파일 정리해줘 " }), "파일 정리해줘");
  assert.equal(t("검토", { 내용: "로그인 고쳐줘" }), "!review 로그인 고쳐줘");
  assert.equal(t("초기화"), "!reset");
  assert.equal(t("초기화", { 범위: "all" }), "!reset all");
  assert.equal(t("요약"), "!compact");
  assert.equal(t("요약", { 남길내용: "결정사항" }), "!compact 결정사항");
  assert.equal(t("예약", { 언제: "평일 09:00", 작업: "점검해" }, "추가"), "!schedule 평일 09:00 점검해");
  assert.equal(t("예약", {}, "목록"), "!schedule list");
  assert.equal(t("예약", { 번호: 2 }, "삭제"), "!schedule del 2");
  assert.equal(t("잠금해제", { 코드: "123456" }), "!unlock 123456");
  assert.equal(t("학습", {}, "현황"), "!learn");
  assert.equal(t("학습", { 단어: "시발,욕설" }, "금지어"), "!learn word 시발,욕설");
  assert.equal(t("학습", { 번호: "2,3" }, "적용"), "!learn apply 2,3");
  assert.equal(t("학습", {}, "적용"), "!learn apply 전체");
  assert.equal(t("학습", { 제목: "조선", 내용: "1392년", 공개: true }, "자료추가"), "!learn doc 공개 추가 조선 | 1392년");
  assert.equal(t("학습", { 번호: 1, 공개: false }, "자료공개"), "!learn doc 비공개 1");
  assert.equal(t("학습", { 주소: "https://example.com", 공개: true }, "링크"), "!learn url 공개 https://example.com");
  assert.equal(t("학습", { 검색어: "환율", 공개: true, 최신: "오늘" }, "웹학습"), "!learn web 공개 오늘 환율");
  assert.equal(t("학습", { 주제: "환율", 주기: "1시간", 공개: true }, "주제추가"), "!learn topic 추가 공개 1시간 환율");
  assert.equal(t("학습", { 번호: 2 }, "주제삭제"), "!learn topic 삭제 2");
  assert.equal(t("학습", {}, "취향"), "!learn pref");
  assert.equal(t("학습", { 내용: "존댓말로 짧게" }, "취향"), "!learn pref 존댓말로 짧게");
  assert.equal(t("학습", { 번호: 2 }, "취향삭제"), "!learn pref 삭제 2");
  assert.equal(t("학습", { 내용: "수도는 서울", 번호: 1 }, "정정"), "!learn fix 1 수도는 서울");
  assert.equal(t("학습", { 삭제번호: "1,2" }, "복습"), "!learn review 삭제 1,2");
  assert.equal(t("학습", { 평가: "좋음", 번호: 3 }, "피드백"), "!learn feedback 좋음 3");
  assert.equal(t("학습", {}, "자율"), "!learn autonomy");
  assert.equal(t("학습", { 동작: "켜기" }, "자율"), "!learn autonomy 켜기");
  assert.equal(t("없는명령"), null);
  // 등록하는 모든 명령이 처리된다
  for (const c of bot.slashCommands({ totp: true, remote: true })) {
    const subs = (c.options || []).filter((o) => o.type === 1).map((o) => o.name);
    for (const s of subs.length ? subs : [null]) {
      assert.notEqual(t(c.name, { 내용: "x", 언제: "매일 09:00", 작업: "x", 번호: 1, 코드: "1" }, s), null, `${c.name} ${s ?? ""}`);
    }
  }
});
