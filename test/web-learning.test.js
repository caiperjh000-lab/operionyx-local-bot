// 실시간 웹 학습 시험: 검색·페이지 읽기 결과 저장/갱신, 자동 학습 판단과 쿨다운, !학습 웹 명령.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyLearning, handleLearningCommand, loadLearning, saveLearning, searchKnowledge, formatKnowledgeContext } from "../learning.js";
import {
  MAX_AUTO_TOPICS, MAX_SEARCH_ONLY_KNOWLEDGE, MAX_WEB_TOPICS, TOPIC_QUEUE_MAX, TOPIC_SEARCHED_MAX, addWebTopic, canonicalSource, createAutoWebLearner, createBackgroundWebLearner,
  enqueueTopicExpansion, formatLearningActivity, formatWebLearnResult, formatWebTopics, inferRecency, isNoisyAutoTopic, learnFromWeb, parseWebLearnArgs,
  parseWebTopicArgs, planAutoWebLearning, pruneSearchOnlyKnowledge, recordLearningActivity, topicBase,
} from "../web-learning.js";
import { searchWeb } from "../web-tools.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "op-web-learning-"));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

const NOW = "2026-12-26T00:30:00.000Z";
const fixedNow = () => new Date(NOW);
const SEARCH_RESULTS = [
  { title: "첫 기사", url: "https://news.example.com/a?utm=1#top", snippet: "첫 번째 검색 요약" },
  { title: "둘째 기사", url: "https://news.example.com/b/", snippet: "둘째 검색 요약" },
  { title: "셋째 기사", url: "https://news.example.com/c", snippet: "셋째 검색 요약" },
];
const makeSearch = (results = SEARCH_RESULTS, extra = {}) => async () => ({ provider: "TestSearch", results, ...extra });
const makeFetch = (overrides = {}) => async (url) => {
  if (Object.hasOwn(overrides, url)) {
    const v = overrides[url];
    if (v instanceof Error) throw v;
    return v;
  }
  if (url.includes("/a?")) throw new Error("HTTP 500");
  if (url.includes("/b")) return { url: "https://news.example.com/b/", title: "둘째 기사 제목", text: "둘째 기사 본문입니다. " + "자세한 내용 ".repeat(20) };
  return { url, title: "셋째 기사 제목", text: "셋째 기사 본문입니다. " + "추가 설명 ".repeat(20) };
};

test("웹 학습: 페이지를 읽어 저장하고, 실패한 페이지는 검색 요약으로 대체하며, 같은 출처는 갱신한다", async () => {
  const state = emptyLearning();
  const searchCalls = [];
  const fetchCalls = [];
  const searchImpl = async (query, opts) => {
    searchCalls.push({ query, ...opts });
    if (opts.locale === "global") return { provider: "TestSearch", results: [] };
    return { provider: "TestSearch", results: SEARCH_RESULTS };
  };
  const baseFetch = makeFetch();
  const fetchPageImpl = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return baseFetch(url);
  };
  const r = await learnFromWeb(state, "테스트 소식", {
    recency: "day", maxResults: 3, maxPages: 2, by: "1", now: fixedNow, searchImpl, fetchPageImpl,
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(searchCalls, [
    { query: "테스트 소식", count: 3, recency: "day" },
    { query: "테스트 소식", count: 3, recency: "day", locale: "global" }, // 번역기가 없으면 같은 검색어로 외국 자료도 한 번 더 찾는다
    { query: "테스트 소식", count: 3, recency: "", locale: "global" }, // 최신순 필터로 외국 자료가 없으면 필터를 풀고 재시도
  ]);
  assert.deepEqual(fetchCalls.map((c) => c.url), [SEARCH_RESULTS[0].url, SEARCH_RESULTS[1].url]);
  assert.equal(fetchCalls[0].opts.maxChars, 12000);
  assert.equal(r.provider, "TestSearch");
  assert.equal(r.added, 3);
  assert.equal(r.updated, 0);
  assert.equal(r.failedPages, 1);
  assert.equal(r.public, false);
  assert.equal(r.recency, "day");
  assert.equal(r.recencyApplied, true);
  assert.equal(state.knowledge.length, 3);

  const a = state.knowledge[0];
  assert.equal(a.kind, "search", "페이지를 못 읽으면 검색 요약으로 저장");
  assert.equal(a.source, "https://news.example.com/a?utm=1");
  assert.equal(a.text, "첫 번째 검색 요약");
  assert.equal(a.public, false);
  assert.equal(a.at, NOW);
  assert.equal(a.updatedAt, NOW);
  const b = state.knowledge[1];
  assert.equal(b.kind, "web");
  assert.equal(b.title, "둘째 기사 제목");
  assert.equal(b.source, "https://news.example.com/b");
  assert.match(b.text, /둘째 기사 본문입니다/);
  assert.equal(state.knowledge[2].kind, "search");
  assert.equal(state.knowledge[2].text, "셋째 검색 요약");
  assert.equal(canonicalSource("https://News.Example.com/b/#x"), "https://news.example.com/b");

  // 만든 답장과 프롬프트 참고 자료에 출처·수집 날짜가 보인다
  const out = formatWebLearnResult(r);
  assert.match(out, /실시간 웹 학습 완료/);
  assert.match(out, /새로 3개 · 갱신 0개 · 비공개 · TestSearch · 오늘 기준/);
  assert.match(out, /페이지 읽기 실패 1개/);
  assert.match(out, /news\.example\.com\/b/);
  assert.ok(searchKnowledge(state, "둘째 기사 본문").length >= 1);
  const ctx = formatKnowledgeContext(state, "둘째 기사 본문");
  assert.match(ctx, /수집: 2026-12-26/);
  assert.match(ctx, /https:\/\/news\.example\.com\/b/);

  // 같은 출처를 다시 배우면 새로 만들지 않고 갱신하며, 공개 옵션을 주면 공개로 바꾼다
  const second = await learnFromWeb(state, "테스트 소식", {
    recency: "week", publicFlag: true, maxResults: 3, maxPages: 2, by: "1",
    now: () => new Date("2026-12-27T01:00:00.000Z"), searchImpl,
    fetchPageImpl: makeFetch({ [SEARCH_RESULTS[0].url]: { url: "https://news.example.com/a?utm=1", title: "첫 기사 제목", text: "첫 기사 본문입니다. " + "자세한 설명 ".repeat(20) } }),
  });
  assert.equal(second.ok, true);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 3);
  assert.equal(second.public, true);
  assert.equal(state.knowledge.length, 3, "중복 저장하지 않음");
  assert.ok(state.knowledge.every((k) => k.public === true));
  assert.equal(state.knowledge[0].kind, "web", "검색 요약이던 자료가 페이지를 읽으면 갱신");
  assert.equal(state.knowledge[0].updatedAt, "2026-12-27T01:00:00.000Z");
  assert.match(formatWebLearnResult(second), /공개/);

  // 공개 옵션을 주지 않으면 기존 공개 범위를 유지한다
  const third = await learnFromWeb(state, "테스트 소식", { maxResults: 1, maxPages: 0, searchImpl, fetchPageImpl: makeFetch(), now: fixedNow });
  assert.equal(third.updated, 1);
  assert.equal(state.knowledge[0].public, true);
  assert.equal(state.knowledge[0].kind, "web", "검색 요약만 들어와도 이미 읽은 페이지 본문은 유지");
});

test("웹 학습: 검색 실패·결과 없음·저장할 내용 없음·짧은 페이지 대체·신선도 필터 미지원을 처리한다", async () => {
  const state = emptyLearning();
  let r = await learnFromWeb(state, "a", { searchImpl: makeSearch() });
  assert.equal(r.ok, false);
  assert.match(r.error, /2자 이상/);

  r = await learnFromWeb(state, "환율", { searchImpl: async () => { throw new Error("네트워크 오류"); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /웹 검색에 실패했어요: 네트워크 오류/);

  r = await learnFromWeb(state, "환율", { searchImpl: async () => ({ provider: "T", results: [] }) });
  assert.equal(r.ok, false);
  assert.match(r.error, /검색 결과를 찾지 못했어요/);

  // 검색 결과는 있지만 페이지도 못 읽고 요약도 비어 있으면 저장하지 않는다
  r = await learnFromWeb(state, "환율", {
    searchImpl: async () => ({ provider: "T", results: [{ title: "빈 결과", url: "https://empty.example.com/x", snippet: "" }] }),
    fetchPageImpl: async () => { throw new Error("HTTP 404"); },
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /저장할 내용을 찾지 못했어요/);
  assert.equal(state.knowledge.length, 0);

  // 페이지가 너무 짧으면 더 긴 검색 요약을 쓴다
  r = await learnFromWeb(state, "짧은 페이지", {
    maxPages: 1, maxResults: 1, now: fixedNow,
    searchImpl: async () => ({ provider: "T", results: [{ title: "제목", url: "https://short.example.com/x", snippet: "이것은 페이지보다 훨씬 긴 검색 결과 요약 문장입니다." }] }),
    fetchPageImpl: async (url) => ({ url, title: "짧은 제목", text: "짧음" }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.entries[0].kind, "search");
  assert.match(state.knowledge[0].text, /훨씬 긴 검색 결과 요약/);

  // 검색 엔진이 최신순 필터를 지원하지 않으면 결과에 표시한다
  r = await learnFromWeb(state, "최신 소식", {
    recency: "day", maxPages: 0, maxResults: 1, now: fixedNow,
    searchImpl: async () => ({ provider: "Bing", recencyApplied: false, results: [{ title: "RSS 소식", url: "https://rss.example.com/1", snippet: "RSS 요약" }] }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.recencyApplied, false);
  assert.match(formatWebLearnResult(r), /최신순 필터 미지원/);
});

test("웹 학습 옵션과 자동 학습 판단: 최신·시간 표현·모르는 질문만 검색하고 개인·코딩 작업은 건너뛴다", () => {
  assert.deepEqual(parseWebLearnArgs("공개 오늘 환율"), { topic: "환율", publicFlag: true, recency: "day" });
  assert.deepEqual(parseWebLearnArgs("비공개 이번 주 날씨"), { topic: "날씨", publicFlag: false, recency: "week" });
  assert.deepEqual(parseWebLearnArgs("최신 AI 뉴스"), { topic: "AI 뉴스", publicFlag: null, recency: "month" });
  assert.deepEqual(parseWebLearnArgs("공개 이번 달 환율"), { topic: "환율", publicFlag: true, recency: "month" });
  assert.deepEqual(parseWebLearnArgs("조선시대 역사"), { topic: "조선시대 역사", publicFlag: null, recency: "" });
  assert.deepEqual(parseWebLearnArgs("환율 최신"), { topic: "환율 최신", publicFlag: null, recency: "month" });
  assert.equal(inferRecency("실시간 속보"), "day");
  assert.equal(inferRecency("올해 순위"), "year");
  assert.equal(inferRecency("최근 1년"), "year");
  assert.equal(inferRecency("평범한 질문"), "");

  const none = emptyLearning();
  const p1 = planAutoWebLearning("광개토대왕은 언제 즉위했어?", none);
  assert.deepEqual(p1, { query: "광개토대왕은 언제 즉위했어", recency: "", explicit: false });

  const known = emptyLearning();
  known.knowledge.push({ title: "광개토대왕", text: "광개토대왕은 391년에 즉위했다.", source: "역사 노트", kind: "note", public: false, by: "1", at: NOW, updatedAt: NOW });
  assert.equal(planAutoWebLearning("광개토대왕은 언제 즉위했어?", known), null, "이미 아는 질문은 저장 자료를 쓴다");
  const pFresh = planAutoWebLearning("오늘 비트코인 가격 알려줘", known);
  assert.equal(pFresh.recency, "day");
  assert.match(pFresh.query, /비트코인 가격/);
  assert.equal(planAutoWebLearning("최신 환율 알려줘", known).recency, "month", "최신 정보는 기존 자료가 있어도 새로 검색");

  assert.equal(planAutoWebLearning("이 코드 에러 뭐야?", none), null);
  assert.equal(planAutoWebLearning("내 이름이 뭐야?", none), null);
  assert.equal(planAutoWebLearning("오늘 일정 알려줘", none), null);
  assert.equal(planAutoWebLearning("어제 한 작업 정리해줘", none), null);
  assert.equal(planAutoWebLearning("고마워", none), null);
  assert.equal(planAutoWebLearning("!학습 웹 환율", none), null);
  assert.equal(planAutoWebLearning("```js\nconst x = 1;\n```", none), null);
  assert.equal(planAutoWebLearning("가".repeat(200) + " 알려줘", none), null);
  assert.equal(planAutoWebLearning("오늘 날씨", none).recency, "day", "질문 꼴이 아니어도 시간 표현이 있으면 검색");
  assert.ok(planAutoWebLearning("블록체인이 잘 모르겠어", none), "'모르겠' 표현도 검색 후보");
  assert.equal(planAutoWebLearning("이 코드 에러 모르겠어", none), null, "코드 오류는 검색하지 않는다");
});

test("자동 웹 학습기: 쿨다운·동시 실행 방지·저장 실패·검색 실패를 처리한다", async () => {
  const state = emptyLearning();
  const calls = [];
  const saved = [];
  const logs = [];
  let clock = 1000;
  const auto = createAutoWebLearner({
    plan: (text) => (text.includes("검색") ? { query: "테스트 환율", recency: "day" } : null),
    learn: async (st, query, opts) => {
      calls.push({ query, ...opts });
      return { ok: true, added: 1, updated: 0, provider: "Test", entries: [] };
    },
    save: () => { saved.push(Date.now()); },
    log: (level, msg) => { logs.push([level, msg]); },
    now: () => clock,
    cooldownMs: 60_000,
  });
  let r = await auto(state, "최신 검색");
  assert.equal(r.ok, true);
  assert.deepEqual(calls, [{ query: "테스트 환율", recency: "day", publicFlag: null, maxResults: 3, maxPages: 2, by: "auto" }]);
  assert.equal(saved.length, 1);
  assert.equal(logs.at(-1)[0], "info");
  assert.match(logs.at(-1)[1], /실시간 웹 학습/);
  assert.equal(await auto(state, "최신 검색"), null, "쿨다운 동안 같은 질문은 다시 검색하지 않음");
  assert.equal(calls.length, 1);
  assert.equal(await auto(state, "평범한 잡담"), null, "계획이 없으면 아무것도 안 함");
  clock += 60_001;
  r = await auto(state, "최신 검색");
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(saved.length, 2);

  // 같은 검색이 진행 중이면 두 번째 호출은 건너뛴다
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started = 0;
  const slow = createAutoWebLearner({
    plan: () => ({ query: "느린 검색", recency: "" }),
    learn: async () => { started += 1; await gate; return { ok: true, added: 1, updated: 0, provider: "Test" }; },
    save: () => {},
    now: () => 1,
  });
  const first = slow(state, "느린 검색");
  const during = await slow(state, "느린 검색");
  assert.equal(during, null);
  release();
  assert.equal((await first).ok, true);
  assert.equal(started, 1);

  // 검색 실패는 저장하지 않고 경고를 남기며, 다음에 다시 시도할 수 있다
  const failedLogs = [];
  let failCount = 0;
  const failing = createAutoWebLearner({
    plan: () => ({ query: "실패 검색", recency: "" }),
    learn: async () => { failCount += 1; return { ok: false, error: "검색 엔진 오류" }; },
    save: () => { throw new Error("저장하면 안 됨"); },
    log: (level, msg) => { failedLogs.push([level, msg]); },
    now: () => 500,
  });
  assert.equal((await failing(state, "실패 검색")).ok, false);
  assert.equal((await failing(state, "실패 검색")).ok, false);
  assert.equal(failCount, 2, "실패는 쿨다운에 넣지 않음");
  assert.ok(failedLogs.every(([level]) => level === "warn"));
  assert.match(failedLogs[0][1], /실시간 웹 학습 실패: 검색 엔진 오류/);

  // 저장이 실패해도 이미 메모리에 들어간 결과는 돌려주고 경고를 남긴다
  const saveLogs = [];
  const badSave = createAutoWebLearner({
    plan: () => ({ query: "저장 실패 검색", recency: "" }),
    learn: async () => ({ ok: true, added: 1, updated: 0, provider: "Test" }),
    save: () => { throw new Error("디스크 가득"); },
    log: (level, msg) => { saveLogs.push([level, msg]); },
    now: () => 10,
  });
  assert.equal((await badSave(state, "저장 실패 검색")).ok, true);
  assert.ok(saveLogs.some(([level, msg]) => level === "warn" && /저장하지 못했어요: 디스크 가득/.test(msg)));

  // 판단이나 검색이 예외를 내도 대화는 계속된다
  const broken = createAutoWebLearner({
    plan: () => { throw new Error("판단 오류"); },
    learn: async () => { throw new Error("학습 오류"); },
    now: () => 1,
  });
  assert.equal(await broken(state, "아무거나"), null);
  const throwing = createAutoWebLearner({
    plan: () => ({ query: "예외 검색", recency: "" }),
    learn: async () => { throw new Error("학습 오류"); },
    log: (level, msg) => { saveLogs.push([level, msg]); },
    now: () => 2,
  });
  assert.equal(await throwing(state, "예외 검색"), null);
  assert.ok(saveLogs.some(([, msg]) => /실시간 웹 학습 오류: 학습 오류/.test(msg)));
});

test("!learn web 명령: 옵션을 전달하고 결과를 저장하며 실패를 알린다", async () => {
  const state = emptyLearning();
  let saved = 0;
  let captured = null;
  const ctx = {
    allowed: true,
    authorId: "1",
    state,
    save: () => { saved += 1; saveLearning(path.join(tmp, "learning.json"), state); },
    redact: (s) => String(s),
    parseWebLearn: parseWebLearnArgs,
    formatWebLearn: formatWebLearnResult,
    webLearn: async (topic, opts) => {
      captured = { topic, ...opts };
      return learnFromWeb(state, topic, {
        ...opts, by: "1", now: fixedNow, maxResults: 1, maxPages: 1,
        searchImpl: makeSearch([{ title: "기사", url: "https://news.example.com/ok", snippet: "요약" }]),
        fetchPageImpl: async (url) => ({ url, title: "기사 제목", text: "기사 본문입니다. " + "아주 긴 설명 ".repeat(20) }),
      });
    },
  };
  let out = await handleLearningCommand("!learn web 공개 오늘 테스트 환율", ctx);
  assert.deepEqual(captured, { topic: "테스트 환율", recency: "day", publicFlag: true });
  assert.match(out, /실시간 웹 학습 완료/);
  assert.match(out, /새로 1개/);
  assert.match(out, /공개/);
  assert.match(out, /news\.example\.com\/ok/);
  assert.equal(saved, 1);
  assert.equal(state.knowledge.length, 1);
  assert.equal(state.knowledge[0].public, true);

  out = await handleLearningCommand("!learn web", ctx);
  assert.match(out, /쓰는 법/);
  out = await handleLearningCommand("!learn web 공개", ctx);
  assert.match(out, /쓰는 법/);
  out = await handleLearningCommand(`!learn web ${"가".repeat(201)}`, ctx);
  assert.match(out, /200자 이하/);

  const before = saved;
  out = await handleLearningCommand("!learn web 실패", { ...ctx, webLearn: async () => ({ ok: false, error: "검색 엔진 오류" }) });
  assert.match(out, /웹에서 배우지 못했어요: 검색 엔진 오류/);
  assert.equal(saved, before);
  out = await handleLearningCommand("!learn web 예외", { ...ctx, webLearn: async () => { throw new Error("연결 실패"); } });
  assert.match(out, /웹에서 배우지 못했어요: 연결 실패/);
  out = await handleLearningCommand("!learn web 테스트", { ...ctx, webLearn: undefined });
  assert.match(out, /웹 학습 기능을 쓸 수 없어요/);
  out = await handleLearningCommand("!learn web 테스트", {
    ...ctx,
    formatWebLearn: undefined,
    webLearn: async () => ({ ok: true, added: 1, updated: 0 }),
  });
  assert.match(out, /실시간 웹 학습 완료: 새로 1개 · 갱신 0개/);
});

test("관심 주제: 옵션 해석·추가/갱신·자동/수동 한도와 목록·활동 기록", () => {
  assert.deepEqual(parseWebTopicArgs("1시간 최신 환율"), { topic: "최신 환율", publicFlag: null, everyMin: 60, recency: "month" });
  assert.deepEqual(parseWebTopicArgs("공개 30분 AI 뉴스"), { topic: "AI 뉴스", publicFlag: true, everyMin: 30, recency: "month" });
  assert.deepEqual(parseWebTopicArgs("비공개 매일 조선시대"), { topic: "조선시대", publicFlag: false, everyMin: 1440, recency: "" });
  assert.deepEqual(parseWebTopicArgs("매시간 주식"), { topic: "주식", publicFlag: null, everyMin: 60, recency: "" });
  assert.deepEqual(parseWebTopicArgs("7일 우주"), { topic: "우주", publicFlag: null, everyMin: 10080, recency: "" });
  assert.deepEqual(parseWebTopicArgs("환율"), { topic: "환율", publicFlag: null, everyMin: 360, recency: "month" });
  assert.match(parseWebTopicArgs("10분 우주").error, /15분~7일/);
  assert.match(parseWebTopicArgs("8일 우주").error, /15분~7일/);

  const state = emptyLearning();
  const N1 = "2026-12-26T00:00:00.000Z";
  let res = addWebTopic(state, "최신 환율", { everyMin: 60, publicFlag: true, recency: "month", auto: false, by: "1", now: N1 });
  assert.equal(res.ok, true);
  assert.equal(res.added, true);
  assert.equal(state.topics.length, 1);
  assert.deepEqual(
    { topic: state.topics[0].topic, recency: state.topics[0].recency, public: state.topics[0].public, everyMin: state.topics[0].everyMin, auto: state.topics[0].auto, lastRun: state.topics[0].lastRun },
    { topic: "최신 환율", recency: "month", public: true, everyMin: 60, auto: false, lastRun: "" },
  );
  // 같은 주제를 직접 다시 추가하면 설정을 바꾸고, 자동 학습이 같은 주제를 만나면 직접 설정(간격·자동 여부)은 유지한다
  res = addWebTopic(state, " 최신  환율 ", { everyMin: 120, publicFlag: false, recency: "day", auto: false, by: "1" });
  assert.equal(res.added, false);
  assert.equal(state.topics.length, 1);
  assert.equal(state.topics[0].everyMin, 120);
  assert.equal(state.topics[0].public, false);
  assert.equal(state.topics[0].recency, "day");
  res = addWebTopic(state, "최신 환율", { recency: "month", publicFlag: null, auto: true, by: "auto", now: N1, lastRun: "2026-12-26T01:00:00.000Z" });
  assert.equal(res.added, false);
  assert.equal(state.topics[0].auto, false);
  assert.equal(state.topics[0].everyMin, 120);
  assert.equal(state.topics[0].public, false, "공개 범위를 명시하지 않으면 유지");
  assert.equal(state.topics[0].lastRun, "2026-12-26T01:00:00.000Z");
  assert.equal(state.topics[0].recency, "month");

  // 자동 주제는 기본 12시간마다, 최대 8개까지만 (가장 오래된 자동 주제부터 교체)
  const autoState = emptyLearning();
  res = addWebTopic(autoState, "자동 주제 0", { auto: true, by: "auto", now: N1, lastRun: "2026-12-26T00:00:00.000Z" });
  assert.equal(res.topic.everyMin, 720);
  assert.equal(res.topic.auto, true);
  for (let i = 1; i <= MAX_AUTO_TOPICS + 2; i++) {
    res = addWebTopic(autoState, `자동 주제 ${i}`, { auto: true, by: "auto", now: N1, lastRun: `2026-12-26T${String(i).padStart(2, "0")}:00:00.000Z` });
    assert.equal(res.ok, true);
  }
  assert.equal(autoState.topics.filter((t) => t.auto).length, MAX_AUTO_TOPICS);
  assert.ok(!autoState.topics.some((t) => t.topic === "자동 주제 0"), "가장 오래된 자동 주제는 밀려남");
  assert.ok(autoState.topics.some((t) => t.topic === `자동 주제 ${MAX_AUTO_TOPICS + 2}`));
  // 직접 추가한 주제가 가득 차면 더 이상 추가하지 않는다
  const full = emptyLearning();
  for (let i = 0; i < MAX_WEB_TOPICS; i++) assert.equal(addWebTopic(full, `직접 주제 ${i}`, { auto: false, by: "1" }).ok, true);
  res = addWebTopic(full, "하나 더", { auto: false, by: "1" });
  assert.equal(res.ok, false);
  assert.match(res.error, /최대 30개/);
  assert.equal(addWebTopic(full, "자동 주제", { auto: true }).ok, false, "직접 주제로 가득 차면 자동 주제도 못 넣음");
  assert.equal(addWebTopic(full, "a").ok, false);

  // 목록 표시: 간격·공개 범위·자동·마지막 학습·오류
  const shown = emptyLearning();
  addWebTopic(shown, "최신 환율", { everyMin: 60, publicFlag: true, auto: false, now: N1, lastRun: "2026-12-26T02:30:00.000Z" });
  const t2 = addWebTopic(shown, "AI 뉴스", { auto: true, publicFlag: null, now: N1, lastRun: "2026-12-26T03:00:00.000Z" }).topic;
  t2.lastCount = 3;
  t2.lastError = "검색 시간 초과";
  const list1 = formatWebTopics(emptyLearning());
  assert.match(list1, /아직 관심 주제가 없어요/);
  const list2 = formatWebTopics(shown);
  assert.match(list2, /관심 주제 \(2개 \/ 최대 30\)/);
  assert.match(list2, /최신 환율.*1시간마다.*공개.*12-26 02:30/);
  assert.match(list2, /AI 뉴스.*12시간마다.*자동.*3개.*검색 시간 초과/);

  // 활동 기록은 최근 40건만 남고, 목록은 최신이 위로 온다
  const act = emptyLearning();
  recordLearningActivity(act, { at: N1, event: "web", topic: "", added: 1 });
  assert.equal(act.activity.length, 0, "주제 없는 기록은 버림");
  for (let i = 0; i < 45; i++) {
    recordLearningActivity(act, { at: `2026-12-26T00:${String(i % 60).padStart(2, "0")}:00.000Z`, event: i % 3 === 0 ? "topic" : i % 3 === 1 ? "question" : "web", topic: `기록 ${i}`, added: 1, updated: 2, ok: i !== 44, note: i === 44 ? "검색 실패" : "TestSearch" });
  }
  assert.equal(act.activity.length, 40);
  assert.equal(act.activity.at(-1).topic, "기록 44");
  assert.match(formatLearningActivity(emptyLearning()), /아직 기록된 학습 활동이 없어요/);
  const actList = formatLearningActivity(act, { max: 3 });
  assert.match(actList, /최근 학습 활동 \(40건\)/);
  assert.match(actList, /기록 44.*실패: 검색 실패/);
  assert.match(actList, /기록 43.*새로 1 · 갱신 2/);
});

test("!learn topic·activity 명령: 관심 주제 추가와 즉시 학습, 목록·삭제·활동 보기", async () => {
  const state = emptyLearning();
  let saved = 0;
  let captured = null;
  const webResult = {
    ok: true, query: "최신 환율", provider: "TestSearch", recency: "month", recencyApplied: true, added: 1, updated: 0,
    entries: [{ title: "환율 기사", source: "https://news.example.com/fx", kind: "web", chars: 120, updated: false, public: true }],
    public: true, failedPages: 0,
  };
  const ctx = {
    allowed: true,
    authorId: "1",
    state,
    save: () => { saved += 1; saveLearning(path.join(tmp, "learning-topic.json"), state); },
    redact: (s) => String(s),
    parseWebTopic: parseWebTopicArgs,
    addTopic: (topic, opts) => addWebTopic(state, topic, opts),
    formatTopics: () => formatWebTopics(state),
    formatActivity: () => formatLearningActivity(state),
    formatWebLearn: formatWebLearnResult,
    webLearn: async (topic, opts) => { captured = { topic, ...opts }; return webResult; },
  };
  let out = await handleLearningCommand("!learn topic", ctx);
  assert.match(out, /아직 관심 주제가 없어요/);
  out = await handleLearningCommand("!learn topic add 공개 1시간 최신 환율", ctx);
  assert.deepEqual(captured, { topic: "최신 환율", recency: "month", publicFlag: true });
  assert.match(out, /관심 주제로 등록했어요/);
  assert.match(out, /1시간마다 · 공개/);
  assert.match(out, /실시간 웹 학습 완료/);
  assert.equal(saved, 1);
  assert.equal(state.topics.length, 1);
  assert.equal(state.topics[0].auto, false);
  assert.equal(state.topics[0].everyMin, 60);
  assert.equal(state.topics[0].public, true);

  out = await handleLearningCommand("!learn topic", ctx);
  assert.match(out, /관심 주제 \(1개/);
  assert.match(out, /최신 환율/);
  assert.match(out, /1시간마다/);

  out = await handleLearningCommand("!learn topic add 10분 우주", ctx);
  assert.match(out, /15분~7일/);
  out = await handleLearningCommand("!learn topic add", ctx);
  assert.match(out, /쓰는 법/);

  // 바로 학습이 실패해도 관심 주제는 등록되고 다음 배경 학습에 다시 시도한다
  const failCtx = { ...ctx, webLearn: async () => ({ ok: false, error: "검색 엔진 오류" }) };
  out = await handleLearningCommand("!learn topic add 2시간 우주", failCtx);
  assert.match(out, /관심 주제로 등록했어요/);
  assert.match(out, /지금 바로 학습은 실패했어요: 검색 엔진 오류/);
  assert.equal(state.topics.length, 2);

  out = await handleLearningCommand("!learn activity", ctx);
  assert.match(out, /아직 기록된 학습 활동이 없어요/);
  recordLearningActivity(state, { at: NOW, event: "topic", topic: "최신 환율", added: 2, updated: 1, ok: true, note: "TestSearch" });
  out = await handleLearningCommand("!learn activity", ctx);
  assert.match(out, /최근 학습 활동 \(1건\)/);
  assert.match(out, /주제 · \*\*최신 환율\*\* — 새로 2 · 갱신 1/);

  out = await handleLearningCommand("!learn topic 삭제 1", ctx);
  assert.match(out, /관심 주제에서 뺐어요: 최신 환율/);
  assert.equal(state.topics.length, 1);
  assert.equal(state.topics[0].topic, "우주");
  out = await handleLearningCommand("!learn topic 삭제 5", ctx);
  assert.match(out, /해당 번호가 없어요/);
  out = await handleLearningCommand("!learn topic 뭔가", ctx);
  assert.match(out, /쓰는 법/);

  // 관심 주제 기능을 쓸 수 없는 ctx
  out = await handleLearningCommand("!learn topic add 우주", { ...ctx, addTopic: undefined });
  assert.match(out, /관심 주제 기능을 쓸 수 없어요/);
  out = await handleLearningCommand("!learn activity", { ...ctx, formatActivity: undefined });
  assert.match(out, /표시할 수 없어요/);
  out = await handleLearningCommand("!learn topic", { ...ctx, formatTopics: undefined });
  assert.match(out, /표시할 수 없어요/);
});

test("배경 학습기: 관심 주제와 복습 질문을 주기적으로 처리하고 결과·실패를 기록한다", async () => {
  let now = new Date("2026-12-26T03:00:00.000Z");
  const state = emptyLearning();
  addWebTopic(state, "수동 주제", { everyMin: 60, publicFlag: true, recency: "day", auto: false, by: "1", now: "2026-12-26T00:00:00.000Z" });
  const notDue = addWebTopic(state, "아직 안 된 주제", { everyMin: 1440, auto: false, by: "1", now: "2026-12-26T00:00:00.000Z", lastRun: "2026-12-26T02:30:00.000Z" }).topic;
  addWebTopic(state, "자동 주제", { auto: true, by: "auto", now: "2026-12-26T00:00:00.000Z", lastRun: "2026-12-25T00:00:00.000Z" });
  state.questions.push({ text: "광개토대왕은 언제 즉위했어?", count: 1, tries: 0, firstAt: "2026-12-25T00:00:00.000Z", lastAt: "2026-12-25T00:00:00.000Z", lastTryAt: "" });
  state.questions.push({ text: "방금 실패한 질문은 뭐야?", count: 1, tries: 1, firstAt: "2026-12-25T00:00:00.000Z", lastAt: "2026-12-25T00:00:00.000Z", lastTryAt: "2026-12-26T02:50:00.000Z" });

  const calls = [];
  let saves = 0;
  const logs = [];
  const results = {
    "수동 주제": { ok: true, added: 1, updated: 2, provider: "TestSearch" },
    "광개토대왕은 언제 즉위했어?": { ok: true, added: 2, updated: 0, provider: "TestSearch" },
    "자동 주제": { ok: false, error: "검색 시간 초과" },
  };
  const learner = createBackgroundWebLearner({
    learn: async (st, query, opts) => {
      calls.push({ query, ...opts });
      if (query.startsWith("수동 주제 ") && query !== "수동 주제") {
        return { ok: true, added: 1, updated: 0, provider: "TestSearch", entries: [{ title: "수동 주제 심화 기사 | 테스트" }] };
      }
      return results[query] || { ok: false, error: "예상 밖 질문" };
    },
    save: () => { saves += 1; saveLearning(path.join(tmp, "learning-bg.json"), st); },
    log: (level, msg) => { logs.push([level, msg]); },
    now: () => now,
    batchSize: 2,
  });

  // 1회차: 우선순위(직접 주제 → 복습 질문 → 자동 주제)대로 2개만 처리
  let r = await learner.runCycle(state);
  assert.equal(r.skipped, false);
  assert.deepEqual(r.processed.map((p) => [p.kind, p.topic, p.ok]), [["topic", "수동 주제", true], ["question", "광개토대왕은 언제 즉위했어?", true]]);
  assert.deepEqual(calls.map((c) => c.query), ["수동 주제", "광개토대왕은 언제 즉위했어?"]);
  assert.equal(calls[0].by, "background");
  assert.equal(calls[0].publicFlag, true);
  assert.equal(calls[0].recency, "day");
  assert.equal(calls[1].recency, "", "질문은 시간 표현이 없으면 신선도 필터 없이");
  assert.equal(saves, 1);
  const manual = state.topics.find((t) => t.topic === "수동 주제");
  assert.equal(manual.lastRun, now.toISOString());
  assert.equal(manual.lastCount, 3);
  assert.equal(manual.lastError, "");
  assert.equal(manual.lastQuery, "수동 주제");
  assert.equal(manual.expansions, 0);
  assert.equal(manual.queue.length, 24, "학습이 성공하면 계속 심화 학습할 검색어를 채워 둔다");
  assert.ok(manual.queue.some((q) => q.startsWith("수동 주제 ")), "주제에 검색 각도를 붙인 심화 질문");
  assert.ok(!state.questions.some((q) => q.text === "광개토대왕은 언제 즉위했어?"), "질문을 해결하면 복습 후보에서 뺌");
  assert.ok(state.questions.some((q) => q.text === "방금 실패한 질문은 뭐야?"), "최근 시도한 질문은 아직 건너뜀");
  const fromQ = state.topics.find((t) => t.topic === "광개토대왕은 언제 즉위했어?");
  assert.ok(fromQ && fromQ.auto === true && fromQ.lastRun === now.toISOString(), "해결한 질문은 자동 관심 주제로 등록");
  assert.equal(fromQ.queue.length, 24, "해결한 질문도 계속 심화 학습 대기열을 채운다");
  assert.equal(state.topics.find((t) => t.topic === "자동 주제").lastRun, "2026-12-25T00:00:00.000Z", "1회차에는 아직 처리 전");
  assert.equal(notDue.lastRun, "2026-12-26T02:30:00.000Z");
  assert.equal(state.activity.length, 2);
  assert.equal(state.activity[0].event, "topic");
  assert.equal(state.activity[0].added, 1);
  assert.equal(state.activity[0].updated, 2);
  assert.equal(state.activity[1].event, "question");
  assert.match(state.activity[1].note, /복습 후보 질문을 웹에서 배움/);
  assert.ok(logs.some(([level, msg]) => level === "info" && /배경 학습\(주제\): "수동 주제"/.test(msg)));
  assert.ok(logs.some(([level, msg]) => level === "info" && /배경 학습\(질문 해결\)/.test(msg)));

  // 2회차: 최근 시도한 질문은 건너뛰고, 기한이 된 자동 주제(실패)와 수동 주제의 심화 질문을 처리한다
  r = await learner.runCycle(state);
  assert.deepEqual(
    r.processed.map((p) => [p.kind, p.topic, p.query, p.expanded, p.ok]),
    [
      ["topic", "자동 주제", "자동 주제", false, false],
      ["topic", "수동 주제", "수동 주제 개념 정리", true, true],
    ],
  );
  const auto = state.topics.find((t) => t.topic === "자동 주제");
  assert.equal(auto.lastRun, now.toISOString());
  assert.equal(auto.lastCount, 0);
  assert.equal(auto.lastError, "검색 시간 초과");
  assert.equal(manual.expansions, 1);
  assert.equal(manual.lastQuery, "수동 주제 개념 정리");
  assert.equal(manual.lastCount, 1);
  assert.equal(manual.lastError, "", "심화 학습 성공으로 이전 오류를 지움");
  assert.ok(manual.searched.includes("수동 주제 개념 정리"));
  assert.equal(manual.queue.length, 24, "하나 처리한 뒤 다음 심화 질문으로 대기열을 다시 채움");
  assert.ok(!manual.queue.includes("수동 주제 개념 정리"), "이미 한 질문은 다시 넣지 않음");
  assert.equal(saves, 2);
  assert.equal(state.activity.at(-2).ok, false);
  assert.equal(state.activity.at(-2).event, "topic");
  assert.match(state.activity.at(-2).note, /검색 시간 초과/);
  assert.equal(state.activity.at(-1).ok, true);
  assert.equal(state.activity.at(-1).event, "topic");
  assert.match(state.activity.at(-1).note, /TestSearch · 심화/);
  assert.ok(logs.some(([level, msg]) => level === "warn" && /배경 학습 실패\(주제\): "자동 주제"/.test(msg)));
  assert.ok(logs.some(([level, msg]) => level === "info" && /배경 학습\(심화\): "수동 주제" ← "수동 주제 개념 정리"/.test(msg)));

  // 할 일이 없으면 아무것도 하지 않고 저장도 안 함
  r = await learner.runCycle(emptyLearning());
  assert.deepEqual(r.processed, []);
  assert.equal(saves, 2);

  // 실패한 복습 질문은 30분 동안 건너뛰고, 30분 뒤 다시 시도해 성공하면 뺀다
  const qState = emptyLearning();
  qState.questions.push({ text: "실패하는 질문은 뭐야?", count: 2, tries: 0, firstAt: "2026-12-25T00:00:00.000Z", lastAt: "2026-12-25T00:00:00.000Z", lastTryAt: "" });
  let qCalls = 0;
  let qNow = new Date("2026-12-26T05:00:00.000Z");
  const qLearner = createBackgroundWebLearner({
    learn: async () => { qCalls += 1; return qCalls === 1 ? { ok: false, error: "검색 결과 없음" } : { ok: true, added: 1, updated: 0, provider: "Test" }; },
    save: () => {},
    log: () => {},
    now: () => qNow,
    batchSize: 2,
  });
  r = await qLearner.runCycle(qState);
  assert.equal(r.processed[0].ok, false);
  assert.equal(qState.questions.length, 1);
  assert.equal(qState.questions[0].tries, 1);
  assert.equal(qState.questions[0].lastTryAt, qNow.toISOString());
  assert.equal(qState.activity.length, 0, "실패한 질문은 활동 기록을 어지럽히지 않음");
  r = await qLearner.runCycle(qState);
  assert.deepEqual(r.processed, [], "30분 안에는 다시 시도하지 않음");
  assert.equal(qCalls, 1);
  qNow = new Date("2026-12-26T05:31:00.000Z");
  r = await qLearner.runCycle(qState);
  assert.equal(r.processed[0].ok, true);
  assert.equal(qCalls, 2);
  assert.equal(qState.questions.length, 0);
  assert.equal(qState.topics.length, 1);
  assert.equal(qState.topics[0].auto, true);
  assert.equal(qState.activity.length, 1);
  assert.equal(qState.activity[0].event, "question");

  // 진행 중이면 두 번째 호출은 건너뛰고, 저장 실패는 경고만 남긴다
  const cState = emptyLearning();
  addWebTopic(cState, "느린 주제", { auto: false, now: "2026-12-26T00:00:00.000Z" });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const cLogs = [];
  const slow = createBackgroundWebLearner({
    learn: async () => { await gate; return { ok: true, added: 0, updated: 1, provider: "Test" }; },
    save: () => { throw new Error("디스크 가득"); },
    log: (level, msg) => { cLogs.push([level, msg]); },
    now: () => new Date("2026-12-26T06:00:00.000Z"),
    batchSize: 2,
  });
  const first = slow.runCycle(cState);
  const second = await slow.runCycle(cState);
  assert.equal(second.skipped, true);
  assert.deepEqual(second.processed, []);
  release();
  const done = await first;
  assert.equal(done.processed[0].ok, true);
  assert.ok(cLogs.some(([level, msg]) => level === "warn" && /저장하지 못했어요: 디스크 가득/.test(msg)));

  // 학습 함수가 예외를 던져도 주제는 실패로 기록하고 다음 항목을 계속한다
  const eState = emptyLearning();
  addWebTopic(eState, "예외 주제", { everyMin: 15, auto: false, now: "2026-12-26T00:00:00.000Z" });
  const eLogs = [];
  const throwing = createBackgroundWebLearner({
    learn: async () => { throw new Error("연결 끊김"); },
    save: () => {},
    log: (level, msg) => { eLogs.push([level, msg]); },
    now: () => new Date("2026-12-26T07:00:00.000Z"),
  });
  r = await throwing.runCycle(eState);
  assert.equal(r.processed[0].ok, false);
  assert.match(eState.topics[0].lastError, /연결 끊김/);
  assert.ok(eLogs.some(([level, msg]) => level === "warn" && /연결 끊김/.test(msg)));
  assert.deepEqual((await throwing.runCycle(emptyLearning())).processed, []);
});

test("계속 데이터 쌓기: 심화 질문 대기열과 새 페이지 제목으로 한 주제를 계속 확장한다", async () => {
  assert.equal(topicBase("오늘 비트코인 가격 알려줘"), "비트코인 가격");
  assert.equal(topicBase("최신 AI 뉴스 알려 주세요?"), "AI 뉴스");
  assert.equal(topicBase("조선시대"), "조선시대");

  // 대기열: 핵심 주제 + 검색 각도, 새 페이지 제목(사이트 꼬리 제거), 중복 제외, 최대 24개
  const t = addWebTopic(emptyLearning(), "오늘 비트코인 가격 알려줘", { auto: true, now: NOW, lastRun: NOW }).topic;
  let added = enqueueTopicExpansion(t, { extraTitles: ["비트코인 반감기란? | 코인뉴스", "홈", "짧", "비트코인 가격 개념 정리"] });
  assert.equal(added, TOPIC_QUEUE_MAX);
  assert.equal(t.queue.length, TOPIC_QUEUE_MAX);
  assert.ok(t.queue.every((q) => !/알려줘|오늘/.test(q)), "정리한 핵심 주제로 검색어를 만든다");
  assert.ok(t.queue.includes("비트코인 반감기란?"), "새 페이지 제목에서 뽑은 질문이 먼저 들어감");
  assert.ok(t.queue.includes("비트코인 가격 개념 정리"));
  assert.equal(new Set(t.queue.map((q) => q.toLowerCase())).size, TOPIC_QUEUE_MAX, "대기열에 중복 없음");
  assert.equal(enqueueTopicExpansion(t), 0, "가득 차면 더 넣지 않음");
  // 하나를 처리해 자리가 나면 새 페이지 제목에서 뽑은 질문이 들어온다
  const firstQuery = t.queue.shift();
  t.searched.push(firstQuery);
  const added2 = enqueueTopicExpansion(t, { extraTitles: ["새 페이지 제목 | 사이트", "홈"] });
  assert.equal(added2, 1);
  assert.ok(t.queue.includes("새 페이지 제목"), "사이트 이름 꼬리를 뗀 제목이 다음 심화 질문이 됨");
  // 같은 제목이 또 와도 중복으로 넣지 않는다 (처리한 것은 완료 목록에서 걸러짐)
  t.queue.splice(t.queue.indexOf("새 페이지 제목"), 1);
  t.searched.push("새 페이지 제목");
  enqueueTopicExpansion(t, { extraTitles: ["새 페이지 제목 | 다른 사이트", firstQuery] });
  assert.ok(!t.queue.includes("새 페이지 제목"));
  assert.ok(!t.queue.includes(firstQuery));
  const combined = [...t.queue, ...t.searched].map((q) => q.toLowerCase());
  assert.equal(new Set(combined).size, combined.length, "대기열과 완료 목록 사이에 중복이 생기지 않음");

  // 배경 학습이 기본 질문 → 심화 질문 순으로 계속 돌면서 서로 다른 출처를 지식으로 쌓는다
  const state = emptyLearning();
  addWebTopic(state, "오늘 비트코인 가격 알려줘", { auto: true, now: NOW, lastRun: "2026-12-25T12:00:00.000Z" });
  let clock = new Date("2026-12-26T03:00:00.000Z");
  let pageSeq = 0;
  const queries = [];
  const learner = createBackgroundWebLearner({
    learn: async (st, query, opts) => {
      queries.push({ query, ...opts });
      const u = `https://news.example.com/${encodeURIComponent(query)}`;
      return learnFromWeb(st, query, {
        recency: opts.recency, publicFlag: opts.publicFlag, maxResults: 1, maxPages: 1, by: opts.by, now: () => clock,
        searchImpl: async (q) => ({ provider: "TestSearch", results: [{ title: `${q} 기사 | 예시`, url: u, snippet: `${q} 요약` }] }),
        fetchPageImpl: async (url) => {
          const q = decodeURIComponent(url.split("/").pop());
          pageSeq += 1;
          const title = pageSeq === 1 ? "비트코인 시세 분석 | 예시" : `비트코인 심화 주제 ${pageSeq} | 예시`;
          return { url, title, text: `${q}에 대한 자세한 본문입니다. ${"내용 ".repeat(20)}` };
        },
      });
    },
    save: () => {},
    log: () => {},
    now: () => clock,
    batchSize: 2,
  });
  for (let i = 0; i < 13; i++) {
    const r = await learner.runCycle(state);
    assert.equal(r.processed[0].topic, "오늘 비트코인 가격 알려줘");
    assert.equal(r.processed[0].ok, true);
    clock = new Date(clock.getTime() + 15 * 60_000);
  }
  const topic = state.topics[0];
  assert.equal(topic.expansions, 12, "기본 학습 1번 뒤 12번의 심화 학습");
  assert.equal(queries[0].query, "오늘 비트코인 가격 알려줘");
  assert.equal(queries[1].query, "비트코인 시세 분석", "첫 페이지 제목에서 이어지는 심화 질문");
  assert.equal(queries[1].recency, "", "심화 질문은 기본 신선도 필터 없이");
  assert.equal(state.knowledge.length, 13, "질문마다 새 출처가 쌓여 13개");
  assert.equal(new Set(state.knowledge.map((k) => k.source)).size, 13);
  assert.ok(state.knowledge.every((k) => k.kind === "web" && k.public === false));
  assert.equal(topic.queue.length, TOPIC_QUEUE_MAX, "심화 질문이 계속 보충됨");
  assert.ok(topic.searched.length >= 12);
  const allQueries = [...topic.queue, ...topic.searched].map((q) => q.toLowerCase());
  assert.equal(new Set(allQueries).size, allQueries.length, "대기열과 완료 목록 사이에도 중복 없음");

  // 계속 돌면 같은 주제에서 최대 64개 심화 질문까지 확장하고, 그 뒤에는 기본 주기 갱신만 남는다
  for (let i = 0; i < 80 && topic.queue.length > 0; i++) {
    await learner.runCycle(state);
    clock = new Date(clock.getTime() + 15 * 60_000);
  }
  assert.equal(topic.queue.length, 0);
  assert.equal(topic.searched.length, TOPIC_SEARCHED_MAX);
  assert.equal(topic.expansions, TOPIC_SEARCHED_MAX);
  assert.ok(topic.searched.some((q) => q.includes("심화 주제")), "새 페이지 제목에서 뽑은 질문도 심화 학습에 들어감");
  assert.equal(state.knowledge.length, 1 + TOPIC_SEARCHED_MAX, "기본 1개 + 심화 64개 = 서로 다른 출처 65개가 누적");
  assert.equal(new Set(state.knowledge.map((k) => k.source)).size, 1 + TOPIC_SEARCHED_MAX);
  // 대기열이 비고 기본 갱신 때가 되면 다시 기본 질문으로 최신 자료를 받아 온다
  const before = state.knowledge.length;
  clock = new Date(clock.getTime() + 13 * 3600_000);
  const later = await learner.runCycle(state);
  assert.equal(later.processed[0].expanded, false);
  assert.equal(later.processed[0].query, "오늘 비트코인 가격 알려줘");
  assert.equal(state.knowledge.length, before, "같은 기본 출처는 새로 쌓지 않고 갱신");
  assert.equal(topic.expansions, TOPIC_SEARCHED_MAX);
});

test("지식 저장 한도: learning.json의 지식은 최대 1000개까지 쌓고 오래된 것부터 정리한다", () => {
  const many = emptyLearning();
  for (let i = 0; i < 1005; i++) many.knowledge.push({ title: `지식 ${i}`, text: `내용 ${i}`, source: `https://example.com/${i}`, kind: "web", public: false, by: "1", at: NOW, updatedAt: NOW });
  const file = path.join(tmp, "learning-many.json");
  saveLearning(file, many);
  const loaded = loadLearning(file);
  assert.equal(loaded.knowledge.length, 1000);
  assert.equal(loaded.knowledge[0].title, "지식 5", "넘친 오래된 지식은 버림");
  assert.equal(loaded.knowledge.at(-1).title, "지식 1004");
});

test("외국 자료 함께 찾기: 한국어 주제를 영어로 번역해 전 세계 결과를 섞고, 번역 실패·외국 검색 실패도 처리한다", async () => {
  const calls = [];
  const translated = [];
  const KR = [
    { title: "비트코인 시세", url: "https://news.kr.example/btc", snippet: "국내 시세" },
    { title: "비트코인 전망", url: "https://news.kr.example/outlook", snippet: "국내 전망" },
    { title: "비트코인 차트", url: "https://news.kr.example/chart", snippet: "국내 차트" },
  ];
  const FOREIGN = [
    { title: "Bitcoin price today", url: "https://news.global.example/btc", snippet: "global btc" },
    { title: "Bitcoin market outlook", url: "https://news.global.example/outlook", snippet: "global outlook" },
  ];
  const searchImpl = async (q, opts = {}) => {
    calls.push({ q, ...opts });
    if (opts.locale === "global") return { provider: "GlobalSearch", results: FOREIGN };
    return { provider: "KoreanSearch", results: KR };
  };
  const fetchPageImpl = async (url) => ({
    url,
    title: url.includes("global") ? "Bitcoin Price Today" : "비트코인 시세",
    text: `${url} 에 대한 본문입니다. ${"자세한 내용 ".repeat(20)}`,
  });

  const r = await learnFromWeb(emptyLearning(), "오늘 비트코인 가격", {
    recency: "day", maxResults: 3, maxPages: 2, by: "1", now: fixedNow, searchImpl, fetchPageImpl,
    translateImpl: async (q) => { translated.push(q); return '"Bitcoin price today"'; },
  });
  assert.equal(r.ok, true);
  assert.deepEqual(translated, ["오늘 비트코인 가격"], "한국어 주제만 번역해 외국 검색어를 만든다");
  assert.deepEqual(calls, [
    { q: "오늘 비트코인 가격", count: 3, recency: "day" },
    { q: "Bitcoin price today", count: 3, recency: "day", locale: "global" },
  ]);
  assert.equal(r.provider, "KoreanSearch + GlobalSearch");
  assert.equal(r.foreignQuery, "Bitcoin price today");
  assert.equal(r.originalCount, 2);
  assert.equal(r.foreignCount, 1);
  assert.equal(r.added, 3);
  // 결과 순서: 한국 1 → 외국 1 → 한국 2 (외국 자료가 실제로 포함됨)
  assert.equal(r.entries.length, 3);
  assert.deepEqual(r.entries.map((e) => e.source), ["https://news.kr.example/btc", "https://news.global.example/btc", "https://news.kr.example/outlook"]);
  assert.equal(r.entries[1].title, "Bitcoin Price Today");
  assert.equal(r.entries[1].kind, "web");
  const out = formatWebLearnResult(r);
  assert.match(out, /외국 자료도 함께 검색: "Bitcoin price today" \(1개 포함\)/);
  assert.match(out, /KoreanSearch \+ GlobalSearch/);

  // 번역 결과가 한국어이거나 번역이 실패하면 원래 검색어로 외국 검색을 시도한다 (locale: global)
  calls.length = 0;
  const r2 = await learnFromWeb(emptyLearning(), "서울 날씨", { maxResults: 2, maxPages: 1, maxChars: 1000, now: fixedNow, searchImpl, fetchPageImpl, translateImpl: async () => "서울 날씨" });
  assert.equal(r2.ok, true);
  assert.equal(calls[1].q, "서울 날씨");
  assert.equal(calls[1].locale, "global");
  assert.ok(r2.foreignCount >= 1);
  calls.length = 0;
  const r3 = await learnFromWeb(emptyLearning(), "서울 날씨", { maxResults: 2, maxPages: 1, maxChars: 1000, now: fixedNow, searchImpl, fetchPageImpl, translateImpl: async () => { throw new Error("모델 꺼짐"); } });
  assert.equal(r3.ok, true);
  assert.equal(calls[1].q, "서울 날씨");
  assert.equal(calls[1].locale, "global");
  assert.ok(r3.foreignCount >= 1);

  // 이미 외국어(한국어 없음) 주제는 번역하지 않고 전 세계 검색을 한 번만 한다
  calls.length = 0;
  const r4 = await learnFromWeb(emptyLearning(), "Bitcoin price", { maxResults: 2, maxPages: 1, now: fixedNow, searchImpl, fetchPageImpl, translateImpl: async () => { throw new Error("부르면 안 됨"); } });
  assert.equal(r4.ok, true);
  assert.deepEqual(calls, [{ q: "Bitcoin price", count: 2, recency: "", locale: "global" }]);
  assert.equal(r4.foreignCount, 0);
  assert.equal(r4.added, 2);

  // 최신순 필터로 외국 자료가 비면 필터를 풀고 한 번 더 찾는다
  calls.length = 0;
  let foreignAttempts = 0;
  const retrySearch = async (q, opts = {}) => {
    calls.push({ q, ...opts });
    if (opts.locale === "global") {
      foreignAttempts += 1;
      if (opts.recency) return { provider: "GlobalSearch", results: [] };
      return { provider: "GlobalSearch", results: FOREIGN };
    }
    return { provider: "KoreanSearch", results: KR };
  };
  const r5 = await learnFromWeb(emptyLearning(), "오늘 비트코인 가격", {
    recency: "day", maxResults: 3, maxPages: 1, now: fixedNow, searchImpl: retrySearch, fetchPageImpl, translateImpl: async () => "Bitcoin price today",
  });
  assert.equal(r5.ok, true);
  assert.equal(foreignAttempts, 2);
  assert.deepEqual(calls.map((c) => [c.q, c.locale, c.recency]), [
    ["오늘 비트코인 가격", undefined, "day"],
    ["Bitcoin price today", "global", "day"],
    ["Bitcoin price today", "global", ""],
  ]);
  assert.equal(r5.foreignCount, 1);

  // 원래(한국어) 검색이 실패해도 외국 검색 결과가 있으면 학습을 계속한다
  const r6 = await learnFromWeb(emptyLearning(), "서울 날씨", {
    maxResults: 2, maxPages: 1, now: fixedNow, fetchPageImpl, translateImpl: async () => "Seoul weather",
    searchImpl: async (q, opts = {}) => {
      if (opts.locale !== "global") throw new Error("국내 검색 차단");
      return { provider: "GlobalSearch", results: FOREIGN };
    },
  });
  assert.equal(r6.ok, true);
  assert.equal(r6.provider, "GlobalSearch");
  assert.equal(r6.foreignCount, 2);
  assert.equal(r6.originalCount, 0);

  // 둘 다 실패하면 오류를 알린다
  const r7 = await learnFromWeb(emptyLearning(), "서울 날씨", { searchImpl: async () => { throw new Error("검색 차단"); }, translateImpl: async () => "Seoul weather" });
  assert.equal(r7.ok, false);
  assert.match(r7.error, /웹 검색에 실패했어요: 검색 차단/);

  // searchWeb의 전 세계 옵션: DuckDuckGo는 kl=us-en을 붙인다
  const seen = [];
  const fakeHtml = `<a rel="nofollow" href="//duckduckgo.com/l/?uddg=${encodeURIComponent("https://example.com/global")}&amp;rut=x" class='result-link'>Global Article</a><td class='result-snippet'>summary</td>`;
  const found = await searchWeb("Bitcoin price", {
    count: 1, locale: "global", providers: ["ddg"],
    fetchImpl: async (url) => {
      seen.push(String(url));
      return { ok: true, status: 200, headers: { get: (n) => (String(n).toLowerCase() === "content-type" ? "text/html; charset=utf-8" : "") }, text: async () => fakeHtml };
    },
  });
  assert.equal(found.provider, "DuckDuckGo");
  assert.equal(found.results[0].url, "https://example.com/global");
  assert.equal(new URL(seen[0]).searchParams.get("kl"), "us-en");
});

test("자동 주제 잡음 필터: 잡담·명령문은 자동 등록하지 않고 예전 잡음 자동 주제도 정리한다", async () => {
  assert.equal(isNoisyAutoTopic("실시간으로 학습하고 배우면 돼"), true);
  assert.equal(isNoisyAutoTopic("LLM 활용과 RAG, 보안 기초, Git과 테스트, Discord.js와 봇 구조, HTTP와 API 이해 도 같이 학습하고 배워줘"), true);
  assert.equal(isNoisyAutoTopic("Node.js , JavaScript 이해 하고 기초 학습하고 배워줘"), true);
  assert.equal(isNoisyAutoTopic("파이썬 배워줘"), true);
  assert.equal(isNoisyAutoTopic("비트코인 분석해줘"), true);
  assert.equal(isNoisyAutoTopic("오늘 비트코인 가격 알려줘"), false);
  assert.equal(isNoisyAutoTopic("광개토대왕은 언제 즉위했어?"), false);
  assert.equal(isNoisyAutoTopic("기계 학습"), false);
  assert.equal(isNoisyAutoTopic("딥러닝 학습 방법"), false);

  const state = emptyLearning();
  const noisy = addWebTopic(state, "실시간으로 학습하고 배우면 돼", { auto: true, by: "auto" });
  assert.equal(noisy.ok, false);
  assert.match(noisy.error, /잡담|명령문/);
  assert.equal(state.topics.length, 0);
  const manual = addWebTopic(state, "실시간으로 학습하고 배우면 돼", { auto: false, by: "1" });
  assert.equal(manual.ok, true, "직접 추가한 주제는 그대로 허용");

  // 예전 버전이 자동 등록해 둔 잡음 주제는 배경 학습기가 정리하고, 직접 추가한 주제와 정상 자동 주제는 남긴다
  const cleanState = emptyLearning();
  const legacy = addWebTopic(cleanState, "같이 학습하고 배워줘", { auto: false, by: "auto", now: NOW, lastRun: "2026-12-26T02:00:00.000Z" }).topic;
  legacy.auto = true;
  addWebTopic(cleanState, "실시간으로 학습하고 배우면 돼", { auto: false, by: "1", now: NOW, lastRun: "2026-12-26T02:30:00.000Z" });
  assert.equal(addWebTopic(cleanState, "비트코인 시세", { auto: true, by: "auto", now: NOW, lastRun: "2026-12-26T02:30:00.000Z" }).ok, true);
  let saves = 0;
  const logs = [];
  const learner = createBackgroundWebLearner({
    learn: async () => ({ ok: false, error: "부르면 안 됨" }),
    save: () => { saves += 1; },
    log: (level, msg) => { logs.push([level, msg]); },
    now: () => new Date("2026-12-26T03:00:00.000Z"),
  });
  const r = await learner.runCycle(cleanState);
  assert.deepEqual(r.processed, []);
  assert.equal(saves, 1, "정리한 내용을 저장한다");
  assert.ok(!cleanState.topics.some((t) => t.topic === "같이 학습하고 배워줘"), "잡음 자동 주제 제거");
  assert.ok(cleanState.topics.some((t) => t.topic === "실시간으로 학습하고 배우면 돼"), "직접 추가한 잡음 주제는 유지");
  assert.ok(cleanState.topics.some((t) => t.topic === "비트코인 시세"), "정상 자동 주제는 유지");
  assert.ok(logs.some(([level, msg]) => level === "info" && /잡음 자동 주제 1개 정리/.test(msg)));
});

test("스니펫 지식 정리: 오래되거나 많은 검색 요약을 지우고 읽은 페이지는 유지한다", async () => {
  const state = emptyLearning();
  const now = () => new Date("2026-12-26T12:00:00.000Z");
  const old = "2026-12-01T00:00:00.000Z";
  const fresh = "2026-12-26T01:00:00.000Z";
  state.knowledge.push(
    { title: "오래된 요약", text: "old snippet", source: "https://old.example/1", kind: "search", public: false, at: old, updatedAt: old },
    { title: "읽은 페이지", text: "full page", source: "https://web.example/1", kind: "web", public: false, at: old, updatedAt: old },
    { title: "공개 요약", text: "public snippet", source: "https://pub.example/1", kind: "search", public: true, at: old, updatedAt: old },
    { title: "직접 노트", text: "note", source: "직접", kind: "note", public: false, at: old, updatedAt: old },
  );
  for (let i = 0; i < MAX_SEARCH_ONLY_KNOWLEDGE + 5; i++) {
    const at = new Date(Date.parse(fresh) + i * 1000).toISOString();
    state.knowledge.push({ title: `요약 ${i}`, text: `snippet ${i}`, source: `https://snippet.example/${i}`, kind: "search", public: false, at, updatedAt: at });
  }
  const removed = pruneSearchOnlyKnowledge(state, { now, max: MAX_SEARCH_ONLY_KNOWLEDGE });
  assert.equal(removed, 6, "오래된 요약 1개 + 많은 요약 중 오래된 5개");
  assert.ok(!state.knowledge.some((k) => k.source === "https://old.example/1"));
  assert.ok(state.knowledge.some((k) => k.source === "https://web.example/1"), "페이지 본문은 유지");
  assert.ok(state.knowledge.some((k) => k.source === "https://pub.example/1"), "공개 요약은 유지");
  assert.ok(state.knowledge.some((k) => k.source === "직접"), "직접 노트는 유지");
  assert.equal(state.knowledge.filter((k) => k.kind === "search" && !k.public).length, MAX_SEARCH_ONLY_KNOWLEDGE);
  assert.ok(!state.knowledge.some((k) => /^요약 [0-4]$/.test(k.title)), "가장 오래된 스니펫 5개 제거");
  assert.ok(state.knowledge.some((k) => k.title === `요약 ${MAX_SEARCH_ONLY_KNOWLEDGE + 4}`), "최신 스니펫은 유지");

  // learnFromWeb이 페이지 대신 요약만 받아도 이미 읽어 둔 페이지 본문은 유지한다
  const webState = emptyLearning();
  const url = "https://keep.example/page";
  const first = await learnFromWeb(webState, "테스트 문서", {
    maxResults: 1, maxPages: 1, now: fixedNow,
    searchImpl: async () => ({ provider: "T", results: [{ title: "검색 제목", url, snippet: "짧은 검색 요약" }] }),
    fetchPageImpl: async (u) => ({ url: u, title: "페이지 제목", text: "충분히 긴 페이지 본문입니다. " + "내용 ".repeat(20) }),
  });
  assert.equal(first.ok, true);
  assert.equal(webState.knowledge[0].kind, "web");
  const bodyBefore = webState.knowledge[0].text;
  const second = await learnFromWeb(webState, "테스트 문서", {
    maxResults: 1, maxPages: 0, now: () => new Date("2026-12-27T00:00:00.000Z"),
    searchImpl: async () => ({ provider: "T", results: [{ title: "검색 제목", url, snippet: "더 짧은 요약" }] }),
    fetchPageImpl: async () => { throw new Error("부르면 안 됨"); },
  });
  assert.equal(second.ok, true);
  assert.equal(second.updated, 1);
  assert.equal(webState.knowledge[0].kind, "web", "읽은 페이지를 검색 요약으로 덮어쓰지 않음");
  assert.equal(webState.knowledge[0].text, bodyBefore);
  assert.equal(webState.knowledge[0].updatedAt, "2026-12-27T00:00:00.000Z");
});

test("웹 학습 관련성 검사: 사용자 질문과 무관한 검색 결과는 저장하지 않는다", async () => {
  const state = emptyLearning();
  const r = await learnFromWeb(state, "최신 인공지능 기능 코딩", {
    requireRelevance: true, maxResults: 3, maxPages: 1, now: fixedNow,
    searchImpl: async () => ({
      provider: "T",
      results: [
        { title: "벳맨", url: "https://junk.example/1", snippet: "먹튀검증" },
        { title: "인공지능 코딩 입문", url: "https://good.example/ai", snippet: "인공지능 기능과 코딩 기초" },
      ],
    }),
    fetchPageImpl: async (u) => ({ url: u, title: "인공지능 코딩 입문", text: "인공지능 기능과 코딩을 설명하는 긴 본문입니다. ".repeat(5) }),
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(state.knowledge.length, 1);
  assert.equal(state.knowledge[0].source, "https://good.example/ai");
  assert.ok(!state.knowledge.some((k) => k.source.includes("junk")));

  const bad = await learnFromWeb(emptyLearning(), "리눅스 러너", {
    requireRelevance: true,
    searchImpl: async () => ({ provider: "T", results: [{ title: "ONLY WEBHARD", url: "https://junk.example/2", snippet: "게임" }] }),
    fetchPageImpl: async () => { throw new Error("부르면 안 됨"); },
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /관련 있는 검색 결과/);
});
