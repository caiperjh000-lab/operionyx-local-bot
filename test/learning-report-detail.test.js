// 학습 보고 상세 카드와 `!학습 자료 보기` 시험: 제목만이 아니라 배운 내용을 자세히 보여 준다.
import test from "node:test";
import assert from "node:assert/strict";
import { emptyLearning, handleLearningCommand, learningReportCard, learningReportDetailCards } from "../learning.js";

const NOW = new Date("2026-12-26T03:00:00.000Z");
const SINCE = "2026-12-26T00:00:00.000Z";

test("학습 보고 상세 카드: 최근 배운 지식과 FAQ의 실제 내용을 길게 보여 주고 길면 나눠 보낸다", () => {
  const state = emptyLearning();
  const longText = "리눅스 배포판은 여러 종류가 있고 각각 패키지 관리자와 설치 방법이 다릅니다. ".repeat(80);
  state.knowledge.push(
    {
      title: "리눅스 배포판 안내",
      text: longText,
      source: "https://linux.example/guide",
      kind: "web",
      public: false,
      at: "2026-12-26T01:00:00.000Z",
      updatedAt: "2026-12-26T01:00:00.000Z",
      helpful: 2,
      wrong: 0,
    },
    {
      title: "짧은 메모",
      text: "우분투는 데비안 계열입니다.",
      source: "대화 입력",
      kind: "note",
      public: true,
      at: "2026-12-26T02:00:00.000Z",
      updatedAt: "2026-12-26T02:00:00.000Z",
      helpful: 0,
      wrong: 0,
    },
  );
  state.faq.push({
    question: "리눅스가 뭐야?",
    answer: "컴퓨터 운영체제의 한 종류입니다.",
    by: "1",
    at: "2026-12-26T01:30:00.000Z",
    updatedAt: "2026-12-26T01:30:00.000Z",
  });

  const cards = learningReportDetailCards(state, { since: SINCE, now: NOW, limit: 5 });
  assert.ok(cards.length >= 1);
  const text = cards.map(String).join("\n");
  assert.match(text, /📖 학습 상세 1\//);
  assert.match(text, /리눅스 배포판 안내/);
  assert.match(text, /내용: 리눅스 배포판은 여러 종류가 있고/);
  assert.match(text, /전체 \d+자/);
  assert.match(text, /우분투는 데비안 계열입니다/);
  assert.match(text, /FAQ — 리눅스가 뭐야\?/);
  assert.match(text, /답변: 컴퓨터 운영체제의 한 종류입니다/);
  assert.match(text, /출처: https:\/\/linux\.example\/guide/);
  assert.match(text, /비공개/);
  assert.match(text, /공개/);
  assert.match(text, /내용 최대 800자 표시/);
  assert.doesNotMatch(String(learningReportCard(state, { since: SINCE, now: NOW, limit: 5 })), /우분투는 데비안 계열입니다/, "요약 카드는 간단히, 상세 카드는 내용을 보여 준다");

  // 아주 긴 항목 여러 개는 본문 길이 제한에 맞춰 여러 장으로 나눈다
  const many = emptyLearning();
  for (let i = 0; i < 4; i++) {
    many.knowledge.push({
      title: `긴 자료 ${i + 1}`,
      text: `자료 ${i + 1}의 자세한 설명입니다. `.repeat(120),
      source: `https://example.com/${i + 1}`,
      kind: "web",
      public: false,
      at: `2026-12-26T0${i + 1}:00:00.000Z`,
      updatedAt: `2026-12-26T0${i + 1}:00:00.000Z`,
    });
  }
  const split = learningReportDetailCards(many, { since: SINCE, now: NOW, limit: 4 });
  assert.ok(split.length >= 2, "긴 항목은 여러 상세 카드로 나눈다");
  for (const c of split) assert.ok(c.body.length <= 3600, "카드 본문이 제한을 넘지 않는다");
  assert.deepEqual(learningReportDetailCards(emptyLearning(), { since: SINCE, now: NOW }), []);
});

test("학습 자료 목록·보기: 목록에 내용 미리보기를 넣고 번호로 전체 내용을 본다", async () => {
  const state = emptyLearning();
  const body = "조선은 1392년에 세워졌고 한양으로 도읍을 옮겼습니다. ".repeat(80);
  state.knowledge.push({
    title: "조선시대",
    text: body,
    source: "대화 입력",
    kind: "note",
    public: false,
    at: "2026-12-26T01:00:00.000Z",
    updatedAt: "2026-12-26T01:00:00.000Z",
  });
  const ctx = { allowed: true, authorId: "1", state, save: () => {}, redact: (s) => s };
  const list = await handleLearningCommand("!learn doc list", ctx);
  assert.match(list, /조선시대/);
  assert.match(list, /조선은 1392년에 세워졌고/);
  assert.match(list, /!학습 자료 보기 번호/);
  const view = await handleLearningCommand("!learn doc view 1", ctx);
  assert.match(view, /#1 조선시대/);
  assert.match(view, /출처: 대화 입력/);
  assert.match(view, /조선은 1392년에 세워졌고 한양으로 도읍을 옮겼습니다/);
  assert.match(view, /전체 \d+자/);
  assert.match(await handleLearningCommand("!learn doc view 9", ctx), /해당 번호가 없어요/);
});
