// 디스코드 보고서(강조 글)와 버튼: 디스코드 없이, 보낼 내용이 디스코드의 제한에 맞는지 확인한다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { COLORS, Card, LIMITS, cut, isCard, toDiscord } from "../ui.js";
import { redactSecrets } from "../security.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-cards-"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  TIMEZONE: "Asia/Seoul",
  REMOTE: "false",
  DAILY_RUN_LIMIT: "50",
});
// .env에 TOTP_SECRET이 있어도 잠금 안 걸리게 빈 값으로 미리 설정한다 (loadEnvFile은 이미 설정된 변수를 덮어쓰지 않음. delete로는 .env 값이 새어 들어온다)
process.env.TOTP_SECRET = "";
const { testEnv } = await import("../tools/testenv.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

// 디스코드의 제한: https://discord.com/developers/docs/resources/message#embed-object-embed-limits
function checkEmbed(e, where) {
  assert.equal(typeof e.color, "number", `${where}: 색`);
  const len = (s) => (s === undefined ? 0 : s.length);
  if (e.title !== undefined) assert.ok(e.title.length >= 1 && e.title.length <= 256, `${where}: 제목 1~256자`);
  if (e.description !== undefined) assert.ok(e.description.length >= 1 && e.description.length <= 4096, `${where}: 본문 1~4096자`);
  assert.ok((e.fields || []).length <= 25, `${where}: 항목 25개 이하`);
  let total = len(e.title) + len(e.description) + len(e.footer?.text);
  for (const f of e.fields || []) {
    assert.ok(f.name.length >= 1 && f.name.length <= 256, `${where}: 항목 이름 1~256자`);
    assert.ok(f.value.length >= 1 && f.value.length <= 1024, `${where}: 항목 값 1~1024자 (${f.name})`);
    assert.equal(typeof f.inline, "boolean");
    total += f.name.length + f.value.length;
  }
  if (e.footer) assert.ok(e.footer.text.length >= 1 && e.footer.text.length <= 2048, `${where}: 꼬리말 1~2048자`);
  assert.ok(total <= 6000, `${where}: 전체 6000자 이하 (${total})`);
  assert.ok(e.title || e.description || e.fields?.length || e.footer, `${where}: 내용이 있어야 함`);
}
function checkPayload(p, where) {
  assert.ok((p.content ?? "").length <= 2000, `${where}: 글 2000자 이하`);
  assert.ok((p.embeds || []).length <= 10);
  for (const e of p.embeds || []) checkEmbed(e, where);
  assert.ok((p.components || []).length <= 5, `${where}: 버튼 줄 5개 이하`);
  for (const row of p.components || []) {
    assert.equal(row.type, 1);
    assert.ok(row.components.length >= 1 && row.components.length <= 5, `${where}: 한 줄에 버튼 1~5개`);
    for (const b of row.components) {
      assert.equal(b.type, 2);
      assert.ok([1, 2, 3, 4].includes(b.style), `${where}: 버튼 모양`);
      assert.ok(b.label.length >= 1 && b.label.length <= 80, `${where}: 버튼 글 1~80자`);
      assert.ok(b.custom_id.length >= 1 && b.custom_id.length <= 100, `${where}: 버튼 ID 1~100자`);
    }
  }
  assert.ok((p.content ?? "") !== "" || (p.embeds || []).length, `${where}: 빈 메시지는 보낼 수 없음`);
}

// 카드 구조 → 임베드 꼴 변환. 디스코드에는 이제 임베드를 보내지 않지만, 화면 기준 파일과 시험이 카드 내용을 볼 때 쓰는 꼴이다.
test("카드는 디스코드 임베드로 바뀌고, 제한을 넘는 부분은 잘린다", () => {
  const big = new Card({
    title: "제".repeat(400),
    tone: "warn",
    body: "본".repeat(9000),
    fields: Array.from({ length: 40 }, (_, i) => ({ name: `이름${i}`.repeat(80), value: "값".repeat(3000), inline: i % 2 === 0 })),
    footer: "꼬".repeat(5000),
    buttons: Array.from({ length: 8 }, (_, i) => ({ id: `b${i}`.repeat(90), label: "버튼".repeat(60), style: "danger" })),
  });
  const p = toDiscord(big);
  checkPayload(p, "큰 카드");
  assert.equal(p.embeds[0].color, COLORS.warn);
  assert.ok(p.embeds[0].title.endsWith("…"), "잘린 곳에 …");
  assert.equal(p.components[0].components.length, LIMITS.buttons);

  const small = toDiscord(new Card({ title: "제목", body: "본문", fields: [{ name: "가", value: "나", inline: true }, { name: "빈 값", value: "" }], footer: "꼬리" }));
  assert.deepEqual(small.embeds[0], { color: COLORS.info, title: "제목", description: "본문", footer: { text: "꼬리" }, fields: [{ name: "가", value: "나", inline: true }] });
  assert.deepEqual(small.components, [], "버튼이 없으면 빈 배열 (있던 버튼을 지움)");
  checkPayload(toDiscord(new Card({})), "빈 카드도 보낼 수 있는 꼴");
});

// 이제 모든 보고가 이 글(Card.toString)로 디스코드에 올라간다 — 임베드 대신 강조 글(**제목**, -# 꼬리말).
test("카드를 쓸 수 없는 곳에서는 같은 내용을 글로 쓴다", () => {
  const card = new Card({ title: "제목", body: "본문", fields: [{ name: "한 줄", value: "값" }, { name: "여러 줄", value: "1\n2" }], footer: "꼬리말" });
  assert.equal(String(card), "**제목**\n본문\n**한 줄** 값\n**여러 줄**\n1\n2\n-# 꼬리말");
  assert.equal(String(new Card({ title: "제목", text: "따로 정한 글" })), "따로 정한 글");
  assert.ok(isCard(card));
  assert.ok(!isCard("글"));
});

test("카드의 모든 글에서 비밀값을 가린다 (버튼 ID는 그대로)", () => {
  const key = "sk-ant-api03-" + "A".repeat(40);
  const card = new Card({
    title: `제목 ${key}`, body: `본문 ${key}`, fields: [{ name: `이름 ${key}`, value: `값 ${key}` }], footer: `꼬리 ${key}`,
    buttons: [{ id: "bot:stop", label: `중단 ${key}` }], text: `글 ${key}`,
  }).map(redactSecrets);
  const p = toDiscord(card);
  assert.doesNotMatch(JSON.stringify(p) + String(card), /sk-ant-api03/);
  assert.equal(p.components[0].components[0].custom_id, "bot:stop");
});

test("글·카드를 디스코드에 보낼 꼴로 바꾼다", () => {
  assert.deepEqual(toDiscord("안녕"), { content: "안녕" });
  assert.deepEqual(toDiscord("안녕", { mention: "42" }), { content: "안녕\n-# <@42>" });
  const p = toDiscord(new Card({ title: "제목" }), { mention: "42" });
  assert.equal(p.content, "<@42>");
  assert.equal(toDiscord(new Card({ title: "제목" })).content, "", "글이던 메시지를 카드로 고칠 때 예전 글이 남지 않게 빈 글을 함께 보냄");
  assert.equal(cut("ab😀cd", 4), "ab…", "이모지를 쪼개지 않음");
  assert.equal(cut("짧은 글", 10), "짧은 글");
});

/** 봇에 명령을 보내고, 답으로 온 것을 그대로(글 또는 카드) 돌려준다. */
async function ask(text, channelId = "cards-1") {
  const out = [];
  await bot.handleMessage({
    text, channelId, authorId: "1", attachments: [],
    reply: async (t) => void out.push(t), send: async (t) => void out.push(t), typing: () => () => {},
  });
  return out;
}

// 명령의 답은 카드 구조로 오고, 디스코드에는 sendOut이 같은 내용을 강조 글로 보낸다.
test("명령의 답은 카드로 오고, 디스코드 제한에 맞는다", async () => {
  for (const cmd of ["!도움말", "!상태", "!사용량", "!맥락", "!시스템", "!보안"]) {
    const [first, ...rest] = await ask(cmd);
    assert.equal(rest.length, 0, `${cmd}: 답은 한 장`);
    assert.ok(isCard(first), `${cmd}: 카드`);
    checkPayload(toDiscord(first), cmd);
    assert.ok(String(first).length > 20, `${cmd}: 글로도 내용이 있음`);
  }
  // 상태 카드에 꼭 있어야 할 것들
  const status = String((await ask("!상태"))[0]);
  for (const k of ["작업 폴더", "허용 도구", "검토 모드", "중재 조건", "역할별 이름"]) assert.ok(status.includes(k), `상태에 ${k}`);
  // 사용량의 하루 한도 막대
  assert.match(String((await ask("!사용량"))[0]), /하루 한도.*0 \/ 50회/);
  // 운영체제 이름은 사람이 알아볼 수 있는 말로
  assert.ok(bot.osLabel().length > 3);
  assert.doesNotMatch(bot.osLabel(), /^Windows_NT/);
});

test("PC 상태의 그래픽카드 줄: 온도는 반올림하고, 값이 없으면 그 부분을 뺀다", () => {
  assert.equal(bot.gpuDetail("1024", "16303", "30.38"), "\n1.0GB / 15.9GB · 30°C");
  assert.equal(bot.gpuDetail("512", "8192", "[N/A]"), "\n0.5GB / 8.0GB");
  assert.equal(bot.gpuDetail("[N/A]", "[N/A]", "61"), "\n61°C");
  assert.equal(bot.gpuDetail("[N/A]", "", undefined), "");
});

test("예약 목록: 있으면 카드, 없으면 한 줄, 너무 길면 글", async () => {
  assert.deepEqual(await ask("!예약 목록", "cards-2"), ["예약된 작업이 없어요."]);
  await ask("!예약 평일 09:00 테스트 돌려줘", "cards-2");
  const [list] = await ask("!예약 목록", "cards-2");
  assert.ok(isCard(list));
  checkPayload(toDiscord(list), "예약 목록");
  assert.match(String(list), /예약 목록 \(1개\)[^]*평일 09:00 — 테스트 돌려줘/);
  for (let i = 0; i < 45; i++) await ask(`!예약 매일 0${i % 10}:${10 + i} ${"아주 긴 예약 작업 설명 ".repeat(8)}${i}`, "cards-2");
  const [long] = await ask("!예약 목록", "cards-2");
  assert.equal(typeof long, "string", "카드 한 장에 다 안 들어가면 글로 (잘리지 않게)");
  assert.equal(long.split("\n").length, 46);
  // 그 긴 글은 디스코드의 글자 수 제한에 맞게 여러 메시지로 나뉘어 올라간다
  const sent = [];
  await bot.sendOut(async (p) => void sent.push(p), long);
  assert.ok(sent.length > 1, "한 메시지로 보내면 디스코드가 거절한다");
  for (const p of sent) checkPayload(p, "긴 예약 목록");
  assert.equal(sent.map((p) => p.content).join(""), long, "빠진 글자가 없음");
});

// 톤(색)은 카드 구조와 화면 기준 파일에 남고, 디스코드에는 제목·본문·꼬리말(작은 글) 강조 글로 올라간다.
test("검토 결과 카드: 완료·미완료·중단을 색으로 구분", () => {
  const tone = (code) => toDiscord(bot.outcomeCard(code)).embeds[0].color; // 카드 구조의 톤 (화면 기준 파일이 쓴다)
  for (const c of ["approved", "accepted", "fixed"]) assert.equal(tone(c), COLORS.ok, c);
  for (const c of ["escalated", "no_ruling", "no_arbiter", "not_fixed", "unverified", "unchecked", "review_failed"]) assert.equal(tone(c), COLORS.warn, c);
  for (const c of ["fix_failed", "owner_failed"]) assert.equal(tone(c), COLORS.error, c);
  assert.equal(tone("cancelled"), COLORS.muted);
  assert.equal(bot.outcomeCard(""), null, "검토를 생략했으면 보고서도 없음");
  for (const c of ["approved", "escalated", "cancelled", "fix_failed"]) {
    const card = bot.outcomeCard(c, { reviews: 2, fixes: 1, ms: 125_000 });
    checkPayload(toDiscord(card), c);
    const text = String(card);
    assert.ok(text.startsWith("**") && text.includes("**\n"), `${c}: 제목은 굵은 글씨`);
    assert.ok(text.includes("-# 검토 2회 · 수정 1회 · 걸린 시간 2분 5초"), `${c}: 횟수·시간은 꼬리말(작은 글)`);
  }
  assert.match(bot.outcomeLine("cancelled"), /^🛑 \*\*작업 중단\*\*/);
  assert.doesNotMatch(bot.outcomeLine("cancelled"), /작업 완료/);
});

test("작업 중 상태 카드: 역할 색, 최근 단계, [중단] 버튼", async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const seen = [];
  const ui = { status: async (v) => (seen.push(v), { edit: async (x) => void seen.push(x), remove: async () => {} }) };
  const p = bot.makeProgress(ui, { interval: 10, reportEvery: 0, who: "reviewer" });
  p.step("읽기: src/a_b*.js");
  p.step("mcp__x__y");
  await wait(50);
  await p.done();
  const card = seen.at(-1);
  assert.ok(isCard(card));
  const d = toDiscord(card);
  checkPayload(d, "상태 카드");
  assert.equal(d.embeds[0].color, COLORS.reviewer);
  assert.equal(d.embeds[0].title, "🔍 리뷰어 검토 중");
  assert.equal(d.embeds[0].description, "✓ 읽기: `src/a_b*.js`\n▸ mcp\\_\\_x\\_\\_y", "지난 단계는 ✓, 지금 단계는 ▸. 경로는 코드 글씨로, 꾸밈 문자는 그대로 보이게");
  assert.match(d.embeds[0].footer.text, /^2단계 · \d+초$/);
  assert.deepEqual(d.components[0].components.map((b) => [b.custom_id, b.label, b.style]), [[bot.STOP_BUTTON_ID, "중단", 4]]);
  // 디스코드에는 이 카드 대신 압축 글이 올라간다: 역할 이름·단계 수·경과 시간, 단계는 작은 글씨로
  const text = String(card);
  assert.match(text, /^⚙️ \*\*리뷰어 검토 중\*\* · 2단계 · \d+초\n-# 읽기: src\/a_b\*\.js\n-# mcp__x__y$/, "올라가는 글");
});

// 이제 카드는 항상 글로 올라간다: 임베드도, 거절했을 때의 뒤처리도 없다. 버튼과 부르기는 마지막 조각에만.
test("카드 올리기: 카드를 쓸 수 있으면 카드로, 권한이 없으면 글과 버튼으로, 디스코드가 거절하면 글로", async () => {
  const stop = { id: bot.STOP_BUTTON_ID, label: "중단", style: "danger", emoji: "🛑" };
  const card = new Card({ title: "⚙️ 작업 중", body: "▸ 읽기", footer: "1단계 · 3초", buttons: [stop], text: "⚙️ **작업 중** · 1단계 · 3초" });
  /** 보낸 것을 모으는 가짜 디스코드. fail(payload)이 오류를 돌려주면 그 전송은 실패한다. */
  const fake = (fail = () => null) => {
    const sent = [];
    const deliver = async (p) => {
      const e = fail(p);
      if (e) throw e;
      sent.push(p);
      return { id: sent.length };
    };
    return { sent, deliver };
  };

  // 글은 그대로
  let d = fake();
  await bot.sendOut(d.deliver, "안녕", { mention: "42" });
  assert.deepEqual(d.sent, [{ content: "안녕\n-# <@42>" }]);

  // 카드: 따로 정한 글(text)로 올리고, [중단] 버튼은 그대로 단다. 임베드는 보내지 않는다.
  d = fake();
  assert.deepEqual(await bot.sendOut(d.deliver, card), { id: 1 }, "보낸 메시지를 돌려준다 (나중에 고치거나 지우는 데 씀)");
  assert.equal(d.sent.length, 1);
  checkPayload(d.sent[0], "보고");
  assert.equal(d.sent[0].content, "⚙️ **작업 중** · 1단계 · 3초");
  assert.equal(d.sent[0].embeds, undefined, "임베드는 보내지 않음");
  assert.deepEqual(d.sent[0].components[0].components.map((b) => [b.custom_id, b.label]), [[bot.STOP_BUTTON_ID, "중단"]]);

  // text가 없는 카드: **제목**, 본문, **항목** 값, -# 꼬리말 꼴의 강조 글
  d = fake();
  await bot.sendOut(d.deliver, new Card({ title: "제목", body: "본문", fields: [{ name: "한 줄", value: "값" }], footer: "꼬리말" }), { mention: "42" });
  assert.deepEqual(d.sent, [{ content: "**제목**\n본문\n**한 줄** 값\n-# 꼬리말\n-# <@42>" }]);

  // 긴 내용은 나눠 올리고, 부르기와 버튼은 마지막 조각에만
  d = fake();
  await bot.sendOut(d.deliver, new Card({ title: "긴 글", body: "가".repeat(4000), buttons: [stop] }), { mention: "42" });
  assert.equal(d.sent.length, 3);
  for (const p of d.sent) checkPayload(p, "나눠 올린 글");
  assert.deepEqual(d.sent.map((p) => !!p.components), [false, false, true]);
  assert.deepEqual(d.sent.map((p) => p.content.includes("<@42>")), [false, false, true]);

  // 오류(연결 끊김 등)는 숨기지 않는다
  d = fake(() => Object.assign(new Error("Unknown Channel"), { code: 10003 }));
  await assert.rejects(bot.sendOut(d.deliver, card), /Unknown Channel/);
  assert.equal(d.sent.length, 0);

  // 올리기 직전에 비밀값을 가린다 (카드든 글이든)
  const key = "sk-ant-api03-" + "B".repeat(40);
  d = fake();
  await bot.sendOut(d.deliver, new Card({ title: "결과", body: `키는 ${key}` }));
  await bot.sendOut(d.deliver, `키는 ${key}`);
  assert.equal(d.sent.length, 2);
  assert.doesNotMatch(JSON.stringify(d.sent), /sk-ant-api03/);
});

test("sendOut: 나가는 글·카드에 섞인 한자(중국어·일본어)를 지운다 — 한글만 출력", async () => {
  const CJK = /[㐀-䶿一-鿿豈-﫿]/u;
  const sent = [];
  const deliver = async (p) => (sent.push(p), { id: sent.length });

  // 글: 한자만 지우고 한국어·영문은 남긴다
  sent.length = 0;
  await bot.sendOut(deliver, "오늘 天气 Seoul 很好 입니다");
  const text = sent.at(-1).content;
  assert.ok(!CJK.test(text), `글에 한자가 남으면 안 됨: ${text}`);
  assert.ok(text.includes("오늘") && text.includes("Seoul") && text.includes("입니다"), `한국어·영문은 남아야 함: ${text}`);

  // 카드: 제목·본문의 한자를 지운다 (이제 카드는 항상 글로 올라간다)
  sent.length = 0;
  await bot.sendOut(deliver, new Card({ title: "작업 結果", body: "완료 東京 travel 82" }));
  const cardText = sent.at(-1).content;
  assert.ok(!CJK.test(cardText), `카드에 한자가 남으면 안 됨: ${cardText}`);
  assert.ok(cardText.includes("작업") && cardText.includes("완료") && cardText.includes("travel"), `한국어·영문은 남아야 함: ${cardText}`);
  assert.equal(sent.at(-1).embeds, undefined, "임베드는 보내지 않음");
});

test("sendOut: MEDIA: 줄을 첨부 파일로 추출해 마지막 조각에 단다", async () => {
  const dir = path.join(tmp, "media-out");
  fs.mkdirSync(dir, { recursive: true });
  const ko = path.join(dir, "보고서 결과.hwp");
  fs.writeFileSync(ko, "한글 내용", "utf8");

  // 추출 자체: 줄이 본문에서 지워지고, 파일 목록이 나오고, 실패 항목은 본문 끝에 남긴다
  const good = bot.extractMedia(`주인님, 보고드립니다.\nMEDIA:${ko}\nMEDIA:${ko}`, { root: dir });
  assert.deepEqual(good.files.map((f) => f.name), ["보고서 결과.hwp"], "같은 파일은 한 번만");
  assert.ok(!good.body.includes("MEDIA:"), "추출한 줄은 본문에서 지움");
  assert.equal(good.errors.length, 0);

  const bad = bot.extractMedia(
    [
      "결과입니다.",
      `MEDIA:relative/path.txt`, // 절대 경로 아님
      `MEDIA:${path.join(tmp, "outside.txt")}`, // root 밖 (파일이 없어도 거부 사유가 남음)
      `MEDIA:${path.join(dir, ".env")}`, // 비밀 파일명
      `MEDIA:${path.join(dir, "없는파일.hwp")}`, // 없는 파일
    ].join("\n"),
    { root: dir },
  );
  assert.equal(bad.files.length, 0);
  assert.equal(bad.errors.length, 4, `거부 사유 4개: ${bad.errors.join(" / ")}`);
  assert.ok(bad.body.includes("첨부 실패:"), "실패 목록을 본문 끝에 남김");

  // sendOut: MEDIA 줄은 글에서 빠지고, 첨부는 마지막 조각에 단다 (한국어 파일명이 보존되는지 확인)
  // sendOut은 작업 폴더(WORKING_DIR) 안의 파일만 첨부하므로 시험 파일도 그 안에 만든다
  const outDir = bot.WORKING_DIR;
  fs.mkdirSync(outDir, { recursive: true });
  const koOut = path.join(outDir, "보고서 결과.hwp");
  fs.writeFileSync(koOut, "한글 내용", "utf8");
  const sent = [];
  const deliver = async (p) => (sent.push(p), { id: sent.length });
  await bot.sendOut(deliver, `주인님, 결과를 보냅니다.\nMEDIA:${koOut}`);
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].content.includes("MEDIA:"), "글에는 MEDIA 줄이 남지 않음");
  assert.ok(sent[0].content.includes("주인님"), "본문은 그대로");
  assert.equal(sent[0].files?.length, 1, "마지막 조각에 첨부");
  assert.equal(sent[0].files[0].name, "보고서 결과.hwp", "한국어 파일명 보존");

  // 첨부가 없으면 payload에 files 키가 아예 없다 (기존 동작 유지)
  sent.length = 0;
  await bot.sendOut(deliver, "주인님, 첨부 없는 답입니다.");
  assert.equal("files" in sent[0], false);
});

test("전달 중복 방지: nonce는 (작업 ID, 조각 번호)에서 결정적으로 나온다", () => {
  const a = bot.deliveryNonce("작업-1", 0);
  assert.equal(a, bot.deliveryNonce("작업-1", 0), "같은 입력이면 같은 nonce");
  assert.notEqual(a, bot.deliveryNonce("작업-1", 1), "조각 번호가 다르면 다른 nonce");
  assert.notEqual(a, bot.deliveryNonce("작업-2", 0), "작업 ID가 다르면 다른 nonce");
  assert.match(a, /^\d+$/, "10진수 숫자 문자열");
  // EJClaw 원본과 같은 공식: sha256("jobId:index")의 16진수 앞 16글자를 10진수로
  const expected = BigInt(`0x${createHash("sha256").update("작업-1:0").digest("hex").slice(0, 16)}`).toString(10);
  assert.equal(a, expected);
});

test("전달 중복 방지: 같은 jobId로 다시 보내면 이미 보낸 조각은 건너뛴다", async () => {
  const long = "가".repeat(4000); // 1,900자 단위면 3조각
  const sent = [];
  const deliver = async (p) => (sent.push(p), { id: sent.length });
  const delivery = { jobId: "중복시험-1" };
  await bot.sendOut(deliver, long, { delivery });
  assert.equal(sent.length, 3, "첫 전달은 3조각 모두 보냄");
  assert.deepEqual(sent.map((p) => p.nonce), [0, 1, 2].map((i) => bot.deliveryNonce("중복시험-1", i)), "조각마다 결정적 nonce");
  // 기록이 STATE_DIR/deliveries.json에 남았는지
  const rec = JSON.parse(fs.readFileSync(path.join(bot.STATE_DIR, "deliveries.json"), "utf8"))["중복시험-1"];
  assert.equal(rec.cursor, 3, "마지막 조각까지 보냈음");
  assert.equal(rec.chunks, 3);
  // 같은 jobId로 다시: 한 조각도 다시 보내지 않음 (재전송 중복 방지)
  sent.length = 0;
  const last = await bot.sendOut(deliver, long, { delivery });
  assert.equal(sent.length, 0, "이미 보낸 조각은 건너뜀");
  assert.equal(last, undefined, "다시 보낸 조각이 없으면 돌려줄 메시지도 없음");
  // 다른 jobId면 새로 보냄
  sent.length = 0;
  await bot.sendOut(deliver, long, { delivery: { jobId: "중복시험-2" } });
  assert.equal(sent.length, 3);
  // 조각 수가 다르면 다른 전달로 보고 전부 새로 보냄
  sent.length = 0;
  await bot.sendOut(deliver, "짧은 답", { delivery });
  assert.equal(sent.length, 1);
});

test("전달 중복 방지: 중간에 실패하면 다음 시도는 남은 조각부터 다시 보낸다", async () => {
  const long = "나".repeat(4000);
  const sent = [];
  let calls = 0;
  let failAt = 1; // 두 번째 조각(인덱스 1)에서 실패
  const deliver = async (p) => {
    const n = calls++;
    if (n === failAt) throw new Error("연결 끊김");
    sent.push(p);
    return { id: sent.length };
  };
  const delivery = { jobId: "중복시험-3" };
  await assert.rejects(bot.sendOut(deliver, long, { delivery }), /연결 끊김/);
  assert.equal(sent.length, 1, "첫 조각까지만 나감");
  sent.length = 0; // 재시도가 무엇을 보냈는지 따로 센다
  failAt = -1; // 재시도는 전부 성공
  await bot.sendOut(deliver, long, { delivery });
  assert.equal(sent.length, 2, "남은 두 조각을 이어서 보냄 (첫 조각은 안 보냄)");
  assert.equal(sent[0].nonce, bot.deliveryNonce("중복시험-3", 1));
  assert.equal(sent[1].nonce, bot.deliveryNonce("중복시험-3", 2));
});

test("전달 중복 방지: reconcile이 채널에서 찾으면 그 조각은 다시 보내지 않는다", async () => {
  const long = "다".repeat(4000);
  const sent = [];
  let calls = 0;
  let failAt = 1;
  const deliver = async (p) => {
    const n = calls++;
    if (n === failAt) throw new Error("연결 끊김");
    sent.push(p);
    return { id: sent.length };
  };
  const foundMsg = { id: "채널-메시지-9", nonce: bot.deliveryNonce("중복시험-4", 1), createdTimestamp: Date.now() };
  const reconciled = [];
  const delivery = {
    jobId: "중복시험-4",
    reconcile: async (nonce, notBefore) => {
      reconciled.push([nonce, notBefore]);
      return nonce === foundMsg.nonce ? foundMsg : null;
    },
  };
  // 첫 시도는 기록이 없어서 정합 조회를 하지 않는다
  await assert.rejects(bot.sendOut(deliver, long, { delivery }), /연결 끊김/);
  assert.equal(reconciled.length, 0);
  sent.length = 0; // 첫 시도에 나간 조각은 치우고, 재시도가 무엇을 보냈는지 살핀다
  failAt = -1;
  await bot.sendOut(deliver, long, { delivery });
  assert.equal(reconciled.length, 2, "남은 두 조각은 보내기 전에 채널을 조회함");
  assert.equal(reconciled[0][1], reconciled[1][1], "정합 시각은 첫 시도의 시각으로 고정");
  assert.equal(sent.length, 1, "찾은 조각(1번)은 다시 보내지 않고, 없는 조각(2번)만 보냄");
  assert.equal(sent[0].nonce, bot.deliveryNonce("중복시험-4", 2));
  // 기록이 정합 결과까지 반영해 앞으로 갔는지
  const rec = JSON.parse(fs.readFileSync(path.join(bot.STATE_DIR, "deliveries.json"), "utf8"))["중복시험-4"];
  assert.equal(rec.cursor, 3);
});

test("전달 정합 조회: nonce로 봇 자신의 메시지를 찾고, 잘못된 설정은 거부한다", async () => {
  const mk = (id, nonce, ts, author = "7") => ({ id, nonce, createdTimestamp: ts, author: { id: author } });
  /** 최신순 배열을 디스코드 채널처럼 before 커서로 페이지 나눠 주는 가짜 messages */
  const fakeChannel = (items) => ({
    calls: [],
    async fetch({ limit, before }) {
      this.calls.push({ limit, before });
      let start = 0;
      if (before !== undefined) {
        const idx = items.findIndex((m) => m.id === before);
        if (idx < 0) throw new Error(`없는 커서: ${before}`);
        start = idx + 1;
      }
      const page = items.slice(start, start + limit);
      return { size: page.length, values: () => page.values() };
    },
  });

  // 첫 페이지에서 찾음
  const found = await bot.findBotMessageByNonce(fakeChannel([mk("9", "111", 5000), mk("8", "222", 4000)]), "7", "111", 4500);
  assert.equal(found.id, "9");
  // 남의 글·다른 nonce는 못 찾음
  assert.equal(await bot.findBotMessageByNonce(fakeChannel([mk("9", "111", 5000, "8")]), "7", "111", 4500), null, "남의 글");
  assert.equal(await bot.findBotMessageByNonce(fakeChannel([mk("9", "999", 5000)]), "7", "111", 4500), null, "다른 nonce");
  // 빈 채널은 못 찾음
  assert.equal(await bot.findBotMessageByNonce(fakeChannel([]), "7", "111", 4500), null);
  // 클록 오차: 기준 시각보다 5분 이내의 글은 인정, 오차를 0으로 주면 기준 이전 글은 거부
  assert.equal((await bot.findBotMessageByNonce(fakeChannel([mk("9", "111", 99_500)]), "7", "111", 100_000))?.id, "9", "5분 이내");
  assert.equal(await bot.findBotMessageByNonce(fakeChannel([mk("9", "111", 99_500)]), "7", "111", 100_000, { clockSkewMs: 0 }), null, "오차 0이면 기준 이전");
  // 페이지를 넘어가서 찾음 (150개 중 가장 오래된 것이 답)
  const many = [];
  for (let i = 0; i < 150; i++) many.push(mk(`m${i}`, i === 149 ? "111" : "x", 10_000 - i));
  const ch = fakeChannel(many);
  const far = await bot.findBotMessageByNonce(ch, "7", "111", 0, { clockSkewMs: 1_000_000 });
  assert.equal(far.id, "m149");
  assert.equal(ch.calls.length, 2, "두 번째 페이지에서 찾음");
  // 페이지 한도를 넘으면 에러 (중복 전송을 막으려고)
  await assert.rejects(bot.findBotMessageByNonce(fakeChannel(many), "7", "없음", 0, { clockSkewMs: 1_000_000, maxPages: 1 }), /한도/);
  // 페이지가 진행되지 않으면 에러
  const stuck = { async fetch({ limit }) { const page = many.slice(0, limit); return { size: page.length, values: () => page.values() }; } };
  await assert.rejects(bot.findBotMessageByNonce(stuck, "7", "없음", 0, { clockSkewMs: 1_000_000, maxPages: 3 }), /진행되지 않음/);
  // 잘못된 설정은 거부
  await assert.rejects(bot.findBotMessageByNonce(fakeChannel([]), "7", "111", Number.NaN), /시각/);
  await assert.rejects(bot.findBotMessageByNonce(fakeChannel([]), "7", "111", 0, { pageSize: 0 }), /페이지 크기/);
  await assert.rejects(bot.findBotMessageByNonce(fakeChannel([]), "7", "111", 0, { pageSize: 101 }), /페이지 크기/);
  await assert.rejects(bot.findBotMessageByNonce(fakeChannel([]), "7", "111", 0, { maxPages: 0 }), /페이지 수/);
});

test("긴 글은 카드가 아니어도 나눠 올리고, 슬래시 답장에서는 첫 조각만 답장 자리에 쓴다", async () => {
  const long = "나".repeat(4500);
  const sent = [];
  await bot.sendOut(async (p) => (sent.push(p), { id: sent.length }), long, { mention: "42" });
  assert.equal(sent.length, 3);
  for (const p of sent) checkPayload(p, "나눠 올린 글");
  assert.equal(sent.map((p) => p.content.replace("\n-# <@42>", "")).join(""), long, "빠진 글자가 없음");
  assert.deepEqual(sent.map((p) => p.content.includes("<@42>")), [false, false, true], "부르기는 마지막 조각에만");

  // 슬래시 명령의 답장 자리는 하나뿐이다: 첫 조각만 거기에 쓰고, 나머지는 이어서 올린다
  let slot = [];
  let follow = [];
  const rest = async (p) => void follow.push(p);
  await bot.sendOut(bot.firstThen(async (p) => void slot.push(p), rest), long);
  assert.equal(slot.length, 1, "답장 자리를 여러 번 고쳐 쓰지 않음 (그러면 마지막 조각만 남는다)");
  assert.equal(follow.length, 2);
  assert.equal([...slot, ...follow].map((p) => p.content).join(""), long);

  // 답장 자리가 임베드 꼴을 받으면 버그이다 (이제 카드는 처음부터 글로 나간다): first가 던지면 시험이 실패한다
  slot = [];
  follow = [];
  const first = async (p) => {
    if (p.embeds?.length) throw Object.assign(new Error("Invalid Form Body"), { code: 50035 });
    slot.push(p);
  };
  await bot.sendOut(bot.firstThen(first, rest), new Card({ title: "긴 글", body: "다".repeat(4000) }));
  assert.equal(slot.length, 1);
  assert.equal(follow.length, 2);
  assert.ok(slot[0].content.startsWith("**긴 글**"));
});

test("슬래시 경로 배선: 답장 자리(firstThen)와 전달 중복 방지가 함께 쓸린다", async () => {
  const long = "라".repeat(4000); // 1,900자 단위면 3조각
  const jobId = "slash:상호작용-9:0";
  const slot = [];
  const follow = [];
  const first = async (p) => void slot.push(p);
  const rest = async (p) => void follow.push(p);
  const delivery = { jobId };
  // 첫 전달: 첫 조각은 답장 자리(editReply)에, 나머지는 이어서(followUp·channel.send) 올린다
  await bot.sendOut(bot.firstThen(first, rest), long, { delivery });
  assert.equal(slot.length, 1, "첫 조각만 답장 자리");
  assert.equal(follow.length, 2, "나머지 두 조각은 이어서");
  assert.deepEqual([...slot, ...follow].map((p) => p.nonce), [0, 1, 2].map((i) => bot.deliveryNonce(jobId, i)), "조각마다 결정적 nonce");
  const rec = JSON.parse(fs.readFileSync(path.join(bot.STATE_DIR, "deliveries.json"), "utf8"))[jobId];
  assert.equal(rec.cursor, 3, "세 조각 모두 보냈음");
  assert.equal(rec.chunks, 3);
  // 같은 상호작용을 다시 처리해도(같은 jobId) 이미 보낸 조각은 다시 나가지 않는다
  slot.length = 0;
  follow.length = 0;
  const last = await bot.sendOut(bot.firstThen(first, rest), long, { delivery });
  assert.equal(slot.length + follow.length, 0, "재전송에서 중복 조각 없음");
  assert.equal(last, undefined, "다시 보낸 조각이 없으면 돌려줄 메시지도 없음");
});

test("메시지 경로 배선: reply 호출마다 다른 작업 ID를 쓰고, 같은 메시지를 다시 처리하면 중복 조각이 없다", async () => {
  const long = "마".repeat(4000); // 3조각
  const sent = [];
  const deliver = async (p) => (sent.push(p), { id: sent.length });
  // 메시지 경로의 jobId 공장: reply 호출마다 순번이 증가한다. 한 처리 안에서는 조각 전달이 하나뿐이라 순번이 늘어난다.
  let seq = 0;
  const mkDelivery = () => ({ jobId: `msg:채널-5:메시지-77:${seq++}` });
  // 첫 번째 처리의 첫 reply: msg:채널-5:메시지-77:0
  await bot.sendOut(deliver, long, { delivery: mkDelivery() });
  assert.equal(sent.length, 3, "첫 전달은 3조각 모두 보냄");
  const rec = JSON.parse(fs.readFileSync(path.join(bot.STATE_DIR, "deliveries.json"), "utf8"))["msg:채널-5:메시지-77:0"];
  assert.equal(rec.cursor, 3);
  assert.equal(rec.chunks, 3);
  // 같은 메시지를 다시 처리: 순번이 0부터 다시 시작해 같은 작업 ID가 된다 → 중복 조각 없음
  sent.length = 0;
  seq = 0;
  await bot.sendOut(deliver, long, { delivery: mkDelivery() });
  assert.equal(sent.length, 0, "재처리에서 중복 조각 없음");
});

test("판정 줄 떼어 내기", () => {
  assert.equal(bot.stripProtocol("좋아요.\n\nPROGRESS: YES\nVERDICT: APPROVED\n"), "좋아요.");
  assert.equal(bot.stripProtocol("1. 반영됨\nCHECK: DONE"), "1. 반영됨");
  assert.equal(bot.stripProtocol("RULING: FIX"), "");
  assert.equal(bot.stripProtocol("VERDICT: APPROVED 라고 쓰면 승인입니다.\n설명 끝"), "VERDICT: APPROVED 라고 쓰면 승인입니다.\n설명 끝", "글 중간의 것은 그대로");
  assert.equal(bot.stripProtocol("판정 없이 끝난 글"), "판정 없이 끝난 글");
  // 떼어 낸 뒤에도 판정은 원문에서 읽는다
  assert.equal(bot.verdict("좋아요.\nVERDICT: APPROVED"), "APPROVED");
});
