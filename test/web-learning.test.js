// 실시간 웹 학습 시험: 검색·페이지 읽기 결과 저장/갱신, 자동 학습 판단과 쿨다운, !학습 웹 명령.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyLearning, handleLearningCommand, saveLearning, searchKnowledge, formatKnowledgeContext } from "../learning.js";
import {
  canonicalSource, createAutoWebLearner, formatWebLearnResult, inferRecency, learnFromWeb, parseWebLearnArgs, planAutoWebLearning,
} from "../web-learning.js";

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
  assert.deepEqual(searchCalls, [{ query: "테스트 소식", count: 3, recency: "day" }]);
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
  assert.equal(state.knowledge[0].kind, "search", "maxPages=0이면 검색 요약만");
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
