// 자율 학습(v1) 시험: 후보 우선순위·품질/예산/일일 한도·상태 명령·웹 학습 최소 길이.
import test from "node:test";
import assert from "node:assert/strict";
import { autonomyDayKey, buildAutonomyCandidates, conversationLearningQuery, handleAutonomyCommand, learnConversationGap, normalizeAutonomyState, runAutonomyCycle } from "../autonomy.js";
import { emptyLearning } from "../learning.js";
import { learnFromWeb } from "../web-learning.js";

const NOW = new Date("2026-12-27T09:00:00.000Z"); // 2026-12-27 18:00 KST

test("자율 학습 후보: 복습 질문 → 관심 주제 → 최근 대화 → 탐색 각도 순으로 고르고 개인·비밀·잡음은 뺀다", () => {
  const learning = emptyLearning();
  learning.questions.push({ text: "WSL 기능이 뭔지 설명해줘", count: 1, tries: 0, firstAt: NOW.toISOString(), lastAt: NOW.toISOString(), lastTryAt: "" });
  learning.topics.push(
    { topic: "우주 탐사", recency: "", public: null, everyMin: 360, auto: false, by: "1", at: "2026-12-26T00:00:00.000Z", lastRun: "", lastCount: 0, lastError: "", lastQuery: "", expansions: 0, queue: [], searched: [] },
    { topic: "이미 최근에 한 주제", recency: "", public: null, everyMin: 360, auto: false, by: "1", at: "2026-12-26T00:00:00.000Z", lastRun: "2026-12-27T08:30:00.000Z", lastCount: 1, lastError: "", lastQuery: "", expansions: 0, queue: [], searched: [] },
  );
  learning.knowledge.push({ title: "블랙홀 사진", text: "이미 아는 내용", source: "https://known.example/1", kind: "web", public: false, at: NOW.toISOString(), updatedAt: NOW.toISOString() });
  const sessions = {
    c1: {
      local: {
        updated_at: NOW.getTime(),
        messages: [
          { role: "user", content: "블랙홀 사진은 어떻게 찍어?" },
          { role: "user", content: "내 비밀번호 알려줘" },
          { role: "user", content: "가까운 은하 관측 방법 알려줘" },
          { role: "user", content: "!도움말" },
          { role: "assistant", content: "양자컴퓨터 원리 설명" },
          { role: "user", content: "프로젝트 SECRET 구조 알려줘" },
        ],
      },
    },
    guest: { guest: { messages: [{ role: "user", content: "게스트 질문 주제" }] } },
  };
  const redact = (s) => String(s).replace(/SECRET/g, "[가림]");
  const list = buildAutonomyCandidates({ learning, autonomy: {}, sessions, now: NOW, redact, limit: 20 });
  const sources = list.map((c) => c.source);
  assert.equal(list[0].source, "question");
  assert.match(list[0].query, /WSL/);
  assert.equal(list[1].source, "topic");
  assert.equal(list[1].query, "우주 탐사");
  assert.ok(list.some((c) => c.source === "conversation" && c.query.includes("은하")));
  assert.ok(list.some((c) => c.source === "angle" && c.query.includes("최신 동향")));
  assert.ok(!list.some((c) => /이미 최근에 한 주제/.test(c.query)), "갱신 주기가 안 된 주제는 제외");
  assert.ok(!list.some((c) => /블랙홀/.test(c.query)), "이미 아는 대화 주제는 제외");
  assert.ok(!list.some((c) => /비밀번호|SECRET|게스트|양자컴퓨터|도움말/.test(c.query)), "개인·비밀·잡음·도우미 발화는 제외");

  // 최근 검색한 질문은 쿨다운 동안 다시 고르지 않는다
  const searched = { [list[0].query.toLowerCase()]: NOW.toISOString() };
  const again = buildAutonomyCandidates({ learning, autonomy: { searched }, sessions, now: new Date(NOW.getTime() + 60_000), limit: 20 });
  assert.ok(!again.some((c) => c.source === "question"), "최근 검색한 질문은 건너뜀");
  assert.ok(again.some((c) => c.query === "우주 탐사"));
});

test("자율 학습 실행: 우선순위대로 품질 옵션을 넘겨 학습하고 질문 해결·관심 주제 갱신·일일 한도를 지킨다", async () => {
  const day = autonomyDayKey(NOW);
  const learning = emptyLearning();
  const q = { text: "우주 정거장이 뭔지 알려줘", count: 1, tries: 0, firstAt: NOW.toISOString(), lastAt: NOW.toISOString(), lastTryAt: "" };
  learning.questions.push(q);
  const topic = { topic: "인공지능 코딩", recency: "", public: null, everyMin: 360, auto: false, by: "1", at: "2026-12-26T00:00:00.000Z", lastRun: "", lastCount: 0, lastError: "", lastQuery: "", expansions: 0, queue: [], searched: [] };
  learning.topics.push(topic);
  const autonomy = normalizeAutonomyState({});
  const calls = [];
  const learn = async (state, query, opts) => {
    calls.push({ query, opts });
    return calls.length === 1
      ? { ok: true, added: 1, updated: 0, provider: "TestSearch", at: NOW.toISOString() }
      : { ok: true, added: 2, updated: 1, provider: "TestSearch", at: NOW.toISOString() };
  };
  let savedLearning = 0;
  let savedAutonomy = 0;
  const res = await runAutonomyCycle({
    learning, autonomy, now: NOW, batchSize: 2, dailyMax: 3, learn,
    saveLearning: () => { savedLearning += 1; },
    saveAutonomy: () => { savedAutonomy += 1; },
  });
  assert.equal(res.ran, true);
  assert.equal(res.added, 3);
  assert.equal(res.updated, 1);
  assert.equal(res.dayCount, 3);
  assert.equal(res.processed.length, 2);
  assert.equal(calls.length, 2);
  assert.match(calls[0].query, /우주 정거장/);
  assert.equal(calls[0].opts.requireRelevance, true);
  assert.equal(calls[0].opts.minPageChars, 300);
  assert.equal(calls[0].opts.minSnippetChars, 60);
  assert.equal(calls[0].opts.by, "auto");
  assert.equal(learning.questions.length, 0, "성공한 복습 질문은 뺀다");
  assert.equal(learning.topics.length, 1, "새 관심 주제를 자동 등록하지 않는다");
  assert.equal(topic.queue.length, 0, "심화 질문 대기열을 채우지 않는다");
  assert.ok(topic.lastRun, "관심 주제 갱신 시각 기록");
  assert.equal(learning.activity.length, 2);
  assert.match(learning.activity[0].note, /자율 학습\(복습 질문\)/);
  assert.equal(autonomy.day, day);
  assert.equal(autonomy.dayCount, 3);
  assert.equal(autonomy.searched[calls[0].query.toLowerCase()], NOW.toISOString());
  assert.equal(savedLearning, 2);
  assert.equal(savedAutonomy, 1);

  // 이미 하루 한도에 도달하면 학습을 시도하지 않는다
  const limitedAutonomy = normalizeAutonomyState({ day, dayCount: 3 });
  let noCalls = 0;
  const limited = await runAutonomyCycle({
    learning: emptyLearning(), autonomy: limitedAutonomy, now: NOW, batchSize: 2, dailyMax: 3,
    learn: async () => { noCalls += 1; return { ok: true, added: 1, updated: 0 }; },
  });
  assert.equal(limited.ran, false);
  assert.equal(limited.reason, "daily_limit");
  assert.equal(noCalls, 0);
  assert.ok(limitedAutonomy.lastRunAt);

  // 꺼져 있으면 실행하지 않는다
  const off = await runAutonomyCycle({ learning: emptyLearning(), autonomy: { enabled: false }, now: NOW, learn: async () => ({ ok: true, added: 1 }) });
  assert.equal(off.ran, false);
  assert.equal(off.reason, "disabled");

  // 실패는 활동에 남기고 질문을 지우지 않는다
  const failLearn = emptyLearning();
  const fq = { text: "실패할 질문이 뭐야", count: 1, tries: 0, firstAt: NOW.toISOString(), lastAt: NOW.toISOString(), lastTryAt: "" };
  failLearn.questions.push(fq);
  const failed = await runAutonomyCycle({
    learning: failLearn, autonomy: normalizeAutonomyState({}), now: NOW, batchSize: 1, dailyMax: 5,
    learn: async () => ({ ok: false, error: "관련 자료 없음" }),
  });
  assert.equal(failed.ran, true);
  assert.equal(failed.processed[0].ok, false);
  assert.equal(failLearn.questions.length, 1);
  assert.equal(failLearn.activity[0].ok, false);
  assert.match(failLearn.activity[0].note, /자율 학습 실패/);
});

test("자율 학습 명령: 상태·켜기·끄기·지금 실행과 저장 실패 복구", async () => {
  const st = normalizeAutonomyState({});
  const opts = { autonomy: st, intervalMin: 60, batch: 2, dailyMax: 10, now: NOW, save: () => true };
  const status = await handleAutonomyCommand("", opts);
  assert.match(status, /자율 학습\(v1\)\*\*: 켜짐/);
  assert.match(status, /60분마다 · 한 번에 최대 2개/);
  assert.match(status, /오늘 학습: 0\/10개/);

  const off = await handleAutonomyCommand("끄기", opts);
  assert.match(off, /껐어요/);
  assert.equal(st.enabled, false);
  assert.match(await handleAutonomyCommand("지금", opts), /꺼져 있어요/);
  const on = await handleAutonomyCommand("켜기", opts);
  assert.match(on, /켰어요/);
  assert.equal(st.enabled, true);

  let ran = 0;
  const now = await handleAutonomyCommand("지금", {
    ...opts,
    runNow: async () => {
      ran += 1;
      return { ran: true, dayCount: 1, dailyMax: 10, added: 1, updated: 0, processed: [{ query: "테스트 주제", source: "conversation", ok: true, added: 1, updated: 0 }] };
    },
  });
  assert.equal(ran, 1);
  assert.match(now, /자율 학습 실행 결과/);
  assert.match(now, /테스트 주제/);
  assert.match(now, /새로 1/);

  const failing = normalizeAutonomyState({});
  const failedOff = await handleAutonomyCommand("끄기", { ...opts, autonomy: failing, save: () => false });
  assert.match(failedOff, /저장하지 못했어요/);
  assert.equal(failing.enabled, true, "저장 실패 시 이전 상태 유지");
});

test("대화 중 모르는 지식: 안전한 질문만 검색어로 뽑고 개인·비밀·작업·이미 아는 내용은 뺀다", () => {
  const learning = emptyLearning();
  const redact = (s) => String(s).replace(/SECRET/g, "[가림]");
  const q1 = conversationLearningQuery("혹시 React 서버 컴포넌트가 뭔지 설명해줘?", { learning, redact });
  assert.match(q1, /React 서버 컴포넌트/);
  assert.ok(!q1.startsWith("혹시"));
  assert.match(conversationLearningQuery("A4000 중고 가격이 얼마해?", { learning, redact }), /A4000 중고 가격이/);
  assert.match(conversationLearningQuery("메타프롬프팅이 잘 모르겠어", { learning, redact }), /메타프롬프팅/, "'모르겠' 표현도 학습 후보");
  for (const bad of [
    "이 코드 오류 고쳐줘?",
    "로그인 오류 고쳐줄 수 있어?",
    "내 비밀번호 알려줘?",
    "오늘 일정 알려줘?",
    "프로젝트 SECRET 구조 알려줘?",
    "```js\nconst x = 1;\n```",
    "!학습 웹 테스트",
    "https://example.com 이게 뭐야?",
    "아까 말한 그거 뭐야?",
  ]) {
    assert.equal(conversationLearningQuery(bad, { learning, redact }), "", bad);
  }
  learning.knowledge.push({ title: "블랙홀 사진", text: "블랙홀 사진은 전파 망원경으로 관측한 영상이다.", source: "https://known.example/1", kind: "web", public: false, at: NOW.toISOString(), updatedAt: NOW.toISOString() });
  assert.equal(conversationLearningQuery("블랙홀 사진은 어떻게 찍어?", { learning, redact }), "", "이미 아는 질문은 제외");
});

test("대화 중 모르는 지식 학습: 품질 기준·하루 한도 안에서 저장하고 실패는 한도에 넣지 않는다", async () => {
  const day = autonomyDayKey(NOW);
  const learning = emptyLearning();
  const autonomy = normalizeAutonomyState({ day, dayCount: 8 });
  const calls = [];
  let savedLearning = 0;
  let savedAutonomy = 0;
  const gap = await learnConversationGap({
    learning, autonomy, text: "A4000 중고 가격이 얼마해?", now: NOW, dailyMax: 10,
    learn: async (state, query, opts) => {
      calls.push({ query, opts });
      return { ok: true, added: 2, updated: 0, provider: "Naver", at: NOW.toISOString() };
    },
    saveLearning: () => { savedLearning += 1; },
    saveAutonomy: () => { savedAutonomy += 1; },
  });
  assert.equal(gap.ran, true);
  assert.equal(gap.ok, true);
  assert.equal(gap.added, 2);
  assert.equal(calls.length, 1);
  assert.match(calls[0].query, /A4000 중고 가격이/);
  assert.equal(calls[0].opts.requireRelevance, true);
  assert.equal(calls[0].opts.minPageChars, 300);
  assert.equal(calls[0].opts.minSnippetChars, 60);
  assert.equal(calls[0].opts.maxPerHost, 1);
  assert.equal(calls[0].opts.maxResults, 2, "남은 하루 한도만큼만 결과를 요청");
  assert.equal(calls[0].opts.maxPages, 1);
  assert.equal(autonomy.dayCount, 10);
  assert.equal(learning.activity.length, 1);
  assert.match(learning.activity[0].note, /대화 중 학습/);
  assert.equal(learning.topics.length, 0, "관심 주제를 만들지 않는다");
  assert.equal(savedLearning, 1);
  assert.equal(savedAutonomy, 1);

  // 남은 한도가 1개면 결과도 1개만 요청
  const oneLeft = normalizeAutonomyState({ day, dayCount: 9 });
  const r1 = await learnConversationGap({
    learning, autonomy: oneLeft, text: "파이썬 GIL이 뭔가요?", now: NOW, dailyMax: 10,
    learn: async (_s, _q, opts) => ({ ok: true, added: Number(opts.maxResults), updated: 0, provider: "Naver" }),
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.added, 1);
  assert.equal(oneLeft.dayCount, 10);

  // 한도에 도달하면 검색하지 않는다
  const limited = normalizeAutonomyState({ day, dayCount: 10 });
  let touched = 0;
  const lim = await learnConversationGap({
    learning: emptyLearning(), autonomy: limited, text: "파이썬 GIL이 뭔가요?", now: NOW, dailyMax: 10,
    learn: async () => { touched += 1; return { ok: true, added: 1, updated: 0 }; },
  });
  assert.equal(lim.ran, false);
  assert.equal(lim.reason, "daily_limit");
  assert.equal(touched, 0);

  // 실패하면 한도·활동을 늘리지 않고 오류만 돌려준다
  const failAuto = normalizeAutonomyState({ day, dayCount: 2 });
  const failLearn = emptyLearning();
  const failed = await learnConversationGap({
    learning: failLearn, autonomy: failAuto, text: "파이썬 GIL이 뭔가요?", now: NOW, dailyMax: 10,
    learn: async () => ({ ok: false, error: "관련 자료 없음" }),
  });
  assert.equal(failed.ran, true);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /관련 자료 없음/);
  assert.equal(failAuto.dayCount, 2);
  assert.equal(failLearn.activity.length, 0);
});

test("웹 학습 품질 검사: 최소 페이지·요약 길이에 못 미치는 결과는 저장하지 않는다", async () => {
  const make = () => ({
    searchImpl: async () => ({ provider: "T", results: [{ title: "테스트 문서", url: "https://example.com/short", snippet: "짧은 요약" }] }),
  });
  const shortPage = emptyLearning();
  const r1 = await learnFromWeb(shortPage, "테스트 문서", {
    requireRelevance: true, maxResults: 1, maxPages: 1, minPageChars: 300, minSnippetChars: 60,
    ...make(),
    fetchPageImpl: async (url) => ({ url, title: "테스트 문서", text: "짧은 페이지 본문입니다. ".repeat(5) }),
  });
  assert.equal(r1.ok, false);
  assert.equal(shortPage.knowledge.length, 0);

  const longPage = emptyLearning();
  const r2 = await learnFromWeb(longPage, "테스트 문서", {
    requireRelevance: true, maxResults: 1, maxPages: 1, minPageChars: 300, minSnippetChars: 60,
    ...make(),
    fetchPageImpl: async (url) => ({ url, title: "테스트 문서", text: "테스트 문서의 충분히 긴 본문입니다. ".repeat(20) }),
  });
  assert.equal(r2.ok, true);
  assert.equal(longPage.knowledge.length, 1);
});
