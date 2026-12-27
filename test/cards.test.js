// 디스코드 보고서(강조 글)와 버튼: 디스코드 없이, 보낼 내용이 디스코드의 제한에 맞는지 확인한다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

test("판정 줄 떼어 내기", () => {
  assert.equal(bot.stripProtocol("좋아요.\n\nPROGRESS: YES\nVERDICT: APPROVED\n"), "좋아요.");
  assert.equal(bot.stripProtocol("1. 반영됨\nCHECK: DONE"), "1. 반영됨");
  assert.equal(bot.stripProtocol("RULING: FIX"), "");
  assert.equal(bot.stripProtocol("VERDICT: APPROVED 라고 쓰면 승인입니다.\n설명 끝"), "VERDICT: APPROVED 라고 쓰면 승인입니다.\n설명 끝", "글 중간의 것은 그대로");
  assert.equal(bot.stripProtocol("판정 없이 끝난 글"), "판정 없이 끝난 글");
  // 떼어 낸 뒤에도 판정은 원문에서 읽는다
  assert.equal(bot.verdict("좋아요.\nVERDICT: APPROVED"), "APPROVED");
});
