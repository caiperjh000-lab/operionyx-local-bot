// 네이버 검색 시험: HTML 파서(웹·블로그·뉴스·가격비교), 한국어 검색의 네이버 우선순위와 폴백,
// 국내 가격 질문의 관련성 검사·가격 요약 저장(페이지 요청 생략)을 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import { executeWebTool, cleanNaverQuery, parseNaverResults, searchWeb } from "../web-tools.js";
import { emptyLearning } from "../learning.js";
import { isRelevantWebResult, learnFromWeb, planAutoWebLearning } from "../web-learning.js";

const NAVER_HTML = `<!doctype html><html><body>
<div data-slog-container="urB_coR">
  <a href="https://ad.example/click" data-nlog-area="pwl_nop.none.desc">광고 결과</a>
  <a href="https://search.naver.com/internal" data-nlog-area="urB_coR.w.link">네이버 내부 결과</a>
  <a href="https://shop.example/item/1?utm=1#top" data-nlog-area="urB_coR.w.bread">shop.example › item</a>
  <a href="https://shop.example/item/1?utm=1#top" data-nlog-area="urB_coR.w.link">RTX A4000 중고 시세</a>
  <a href="https://shop.example/item/1?utm=1#top" data-nlog-area="urB_coR.w.link">RTX A4000 중고 가격은 국내 시세 기준 115만원 안팎입니다. 가격 비교 설명이 이어집니다.</a>
  <a href="https://blog.naver.com/demo/1" data-nlog-area="urB_coR.b.profile">데모 블로그</a>
  <a href="https://blog.naver.com/demo/1" data-nlog-area="urB_coR.b.link">5일 전</a>
  <a href="https://blog.naver.com/demo/1" data-nlog-area="urB_coR.b.link">RTX A4000 중고 판매 시세 정리</a>
  <a href="https://blog.naver.com/demo/1" data-nlog-area="urB_coR.b.link">중고나라와 당근 시세를 정리했습니다. 국내 중고 가격은 100만원대입니다.</a>
</div>
<div data-slog-container="nws_all">
  <a href="https://news.example/a" data-nlog-area="nws_all.f.tit">A4000 중고 가격 뉴스</a>
  <a href="https://news.example/a" data-nlog-area="nws_all.f.body">기사 본문 요약입니다.</a>
  <a href="https://news.example/a" data-nlog-area="nws_all.none.sortsim">정렬 탭</a>
</div>
<div data-slog-container="shp_dui">
  <ul>
    <li data-slog-content="shp_dui:0001">
      <a href="https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=111&amp;cat_id=1">대표 링크</a>
      <img alt="Nvidia RTX A4000 &lt;mark&gt;중고&lt;/mark&gt; 16G" />
      <a href="https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=111&amp;cat_id=1"><span>Nvidia RTX A4000 <mark>중고</mark> 16G</span></a>
      <span>2,555,500</span><span>원</span><span>배송비</span><span>무료</span><span>옥션</span>
    </li>
    <li data-slog-content="shp_dui:0002">
      <a href="https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=222&amp;cat_id=1">대표 링크</a>
      <img alt="Nvidia RTX A4000 &lt;mark&gt;중고&lt;/mark&gt; 16G" />
      <span>2,500,000</span><span>원</span><span>롯데ON</span>
    </li>
    <li data-slog-content="shp_dui:0003">
      <a href="https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=333&amp;cat_id=1">대표 링크</a>
      <img alt="RTX A4000 8G &lt;mark&gt;중고&lt;/mark&gt;" />
      <span>590,000</span><span>원</span><span>잇츠PC</span>
    </li>
  </ul>
</div>
<div data-slog-container="urB_b1R">
  <a href="https://namu.wiki/w/A4000" data-nlog-area="urB_b1R.w.link">RTX A4000 나무위키</a>
  <a href="https://namu.wiki/w/A4000" data-nlog-area="urB_b1R.w.link">RTX A4000은 엔비디아의 워크스테이션 그래픽카드입니다. 중고 시세 설명이 이어집니다.</a>
  <a href="https://example.org/dup" data-nlog-area="urB_b1R.w.link">중복</a>
  <a href="https://example.org/dup" data-nlog-area="urB_b1R.w.link">중복 결과 설명</a>
</div>
</body></html>`;

const BING_HTML = `<ol id="b_results"><li class="b_algo"><h2><a href="https://example.org/fallback">폴백 결과</a></h2><div class="b_caption"><p>폴백 설명</p></div></li></ol>`;

function mockResponse(body = "", { status = 200 } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (n) => (String(n).toLowerCase() === "content-type" ? "text/html; charset=utf-8" : "") },
    text: async () => body,
  };
}

test("네이버 결과 파서: 유기적 웹·블로그·뉴스만 읽고 광고·내부 링크·중복을 빼며 가격비교 요약을 섞는다", () => {
  const organic = parseNaverResults(NAVER_HTML, 10);
  assert.equal(organic.length, 5, JSON.stringify(organic.map((r) => r.title)));
  assert.equal(organic[0].title, "RTX A4000 중고 시세");
  assert.equal(organic[0].url, "https://shop.example/item/1?utm=1#top".replace(/#.*$/, ""));
  assert.match(organic[0].snippet, /115만원/);
  assert.equal(organic[1].title, "RTX A4000 중고 판매 시세 정리", "날짜 글은 제외하고 제목·요약을 읽는다");
  assert.match(organic[1].snippet, /중고나라/);
  assert.equal(organic[2].title, "A4000 중고 가격 뉴스");
  assert.equal(organic[2].snippet, "기사 본문 요약입니다.");
  assert.ok(organic.every((r) => r.source === "Naver"));
  assert.ok(!organic.some((r) => /광고|네이버 내부/.test(r.title)), "광고와 네이버 내부 링크는 제외");
  assert.equal(organic.filter((r) => r.url === "https://example.org/dup").length, 1, "같은 주소는 한 번만");
  assert.equal(parseNaverResults(NAVER_HTML, 2).length, 2);

  const withPrices = parseNaverResults(NAVER_HTML, 10, { includeShopping: true });
  const prices = withPrices.filter((r) => r.noFetch);
  assert.equal(prices.length, 2, "가격비교 상품 2개(같은 제목 중복 제거)");
  assert.equal(prices[0].title, "Nvidia RTX A4000 중고 16G");
  assert.match(prices[0].snippet, /네이버 가격비교 2,555,500원/);
  assert.match(prices[0].url, /nv_mid=111&cat_id=1/);
  assert.equal(withPrices[0].noFetch, true, "가격 요약이 먼저 오고");
  assert.equal(withPrices[1].noFetch, undefined, "유기적 결과가 뒤따른다");
  assert.ok(prices.some((r) => r.title.includes("8G") && /590,000원/.test(r.snippet)));
});

test("네이버 검색 질의 정리: 붙여 쓴 한글·영문을 띄우고 끝의 질문 꼬리를 뗀다", () => {
  assert.equal(cleanNaverQuery("A4000중고 가격이 얼마해?"), "A4000 중고 가격이");
  assert.equal(cleanNaverQuery("RTX4090중고 시세 알려줘"), "RTX4090 중고 시세");
  assert.equal(cleanNaverQuery("리눅스 배포판"), "리눅스 배포판");
});

test("웹 검색 기본 순서: 한국어는 네이버가 먼저고, 네이버가 막히면 Bing으로 넘어가며, 전 세계 검색은 Bing부터 쓴다", async () => {
  const calls = [];
  const naverFetch = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    if (u.hostname === "search.naver.com") return mockResponse(NAVER_HTML);
    throw new Error(`unexpected url: ${url}`);
  };
  const out = await executeWebTool(
    "WebSearch",
    { query: "A4000중고 가격이 얼마해", count: 5, recency: "day" },
    { fetchImpl: naverFetch, now: () => new Date("2026-12-27T00:00:00.000Z") },
  );
  assert.match(out, /^Real-time web search results for "A4000중고 가격이 얼마해"/);
  assert.match(out, /Source: Naver; recency filter: past 24 hours; fetched at 2026-12-27T00:00:00\.000Z \(UTC\)/);
  assert.equal(calls.length, 1);
  const u = new URL(calls[0]);
  assert.equal(u.searchParams.get("where"), "web");
  assert.equal(u.searchParams.get("query"), "A4000 중고 가격이");
  assert.equal(u.searchParams.get("nso"), "so:r,p:1d,a:all");
  assert.match(out, /네이버 가격비교 2,555,500원/);
  assert.match(out, /RTX A4000 중고 시세/);

  // 가격비교 위젯에 다른 모델(4070)이 섞여도 질문한 모델(4090)이 아닌 요약은 뺀다
  const wrongPriceHtml = `<div data-slog-container="shp_dui"><ul><li data-slog-content="shp_dui:1">
    <a href="https://cr3.shopping.naver.com/v2/bridge/searchGate?nv_mid=9&amp;cat_id=1">링크</a>
    <img alt="MSI RTX 4070 중고 그래픽카드" /><span>900,000원</span><span>옥션</span>
  </li></ul></div><div data-slog-container="urB_coR">
    <a href="https://shop.example/4090" data-nlog-area="urB_coR.w.link">RTX 4090 중고 시세</a>
    <a href="https://shop.example/4090" data-nlog-area="urB_coR.w.link">RTX 4090 중고 가격은 국내 시세 기준 250만원 안팎입니다.</a>
  </div>`;
  const filteredPrice = await executeWebTool(
    "WebSearch",
    { query: "RTX 4090 중고 시세 알려줘", count: 3 },
    { fetchImpl: async () => mockResponse(wrongPriceHtml) },
  );
  assert.match(filteredPrice, /RTX 4090 중고 시세/);
  assert.ok(!filteredPrice.includes("RTX 4070"), "다른 모델의 가격비교 요약은 뺀다");

  // 네이버가 실패하면 한국어 검색도 Bing HTML로 넘어간다
  const fallbackCalls = [];
  const fallback = await executeWebTool(
    "WebSearch",
    { query: "A4000 중고 가격", count: 2 },
    {
      fetchImpl: async (url) => {
        fallbackCalls.push(String(url));
        const h = new URL(url).hostname;
        if (h === "search.naver.com") return mockResponse("blocked", { status: 503 });
        if (h === "www.bing.com") return mockResponse(BING_HTML);
        throw new Error(`unexpected url: ${url}`);
      },
    },
  );
  assert.match(fallback, /Source: Bing/);
  assert.match(fallback, /폴백 결과/);
  assert.deepEqual(fallbackCalls.map((x) => new URL(x).hostname), ["search.naver.com", "www.bing.com"]);

  // 전 세계 검색(locale=global)과 한국어가 없는 검색은 네이버를 거치지 않는다
  for (const [query, opts] of [["Bitcoin price", { locale: "global" }], ["linux distro", {}], ["서울 날씨", { locale: "global" }]]) {
    const seen = [];
    const found = await searchWeb(query, {
      ...opts,
      count: 1,
      fetchImpl: async (url) => {
        seen.push(new URL(url).hostname);
        if (new URL(url).hostname === "www.bing.com") return mockResponse(BING_HTML);
        throw new Error(`unexpected url: ${url}`);
      },
    });
    assert.equal(found.provider, "Bing", query);
    assert.deepEqual(seen, ["www.bing.com"], query);
  }
});

test("국내 가격 질문 학습: 네이버 가격비교 요약은 페이지를 읽지 않고 저장하고, 국내 시세 결과가 관련성 검사를 통과한다", async () => {
  assert.equal(isRelevantWebResult("A4000중고 가격이 얼마해", { title: "RTX A4000 중고 시세", snippet: "국내 중고 가격 115만원", url: "https://shop.example/1" }), true);
  assert.equal(isRelevantWebResult("3090 중고 가격도 알려줘", { title: "RTX 3090 중고 시세", snippet: "가격", url: "https://shop.example/2" }), true);
  assert.equal(isRelevantWebResult("A4000중고 가격이 얼마해", { title: "벳맨", snippet: "먹튀검증", url: "https://junk.example/1" }), false);
  assert.equal(planAutoWebLearning("A4000 중고 가격 얼마", emptyLearning())?.query, "A4000 중고 가격 얼마");

  const state = emptyLearning();
  const fetched = [];
  const r = await learnFromWeb(state, "A4000중고 가격이 얼마해", {
    requireRelevance: true, maxResults: 3, maxPages: 2, now: () => new Date("2026-12-27T00:00:00.000Z"),
    searchImpl: async (q, opts = {}) => {
      if (opts.locale === "global") {
        return { provider: "GlobalMock", results: [{ title: "RTX A4000 used price", url: "https://www.ebay.com/itm/1", snippet: "RTX A4000 used price USD 500 on eBay" }] };
      }
      return { provider: "Naver", results: parseNaverResults(NAVER_HTML, 3, { includeShopping: true }) };
    },
    fetchPageImpl: async (url) => {
      fetched.push(url);
      if (url.startsWith("https://cr3.shopping.naver.com/")) throw new Error("가격 요약은 페이지를 읽으면 안 됨");
      return { url, title: "RTX A4000 중고 시세", text: "RTX A4000 중고 가격은 국내 시세 기준 115만원 안팎입니다. ".repeat(8) };
    },
    translateImpl: async () => "RTX A4000 used price",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.provider, "Naver + GlobalMock");
  assert.equal(r.originalCount, 2);
  assert.equal(r.foreignCount, 1);
  assert.ok(!fetched.some((u) => u.startsWith("https://cr3.shopping.naver.com/")), "가격비교 요약 URL은 페이지를 읽지 않는다");
  assert.ok(fetched.includes("https://shop.example/item/1?utm=1"), "국내 유기적 결과 페이지는 읽는다");
  const priceKnowledge = state.knowledge.find((k) => k.source.startsWith("https://cr3.shopping.naver.com/"));
  assert.ok(priceKnowledge, "네이버 가격비교 요약이 지식으로 저장된다");
  assert.equal(priceKnowledge.kind, "search");
  assert.match(priceKnowledge.text, /2,555,500원/);
  const domestic = state.knowledge.find((k) => k.source === "https://shop.example/item/1?utm=1");
  assert.ok(domestic, "국내 시세 페이지도 저장된다");
  assert.equal(domestic.kind, "web");
});
