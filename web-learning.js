// 실시간 웹 학습: 공개 웹 검색과 페이지 읽기 결과를 지식(learning.json)으로 저장한다.
// 검색·페이지 읽기는 web-tools.js의 SSRF·크기·시간 제한을 그대로 쓰고, 저장한 내용은 참고 자료로만 쓴다.
import { addKnowledge, hasKnowledgeFor } from "./learning.js";
import { fetchWebPage, searchWeb } from "./web-tools.js";
import { hasHanja } from "./ui.js";

export const RECENCY_LABEL = { day: "오늘", week: "이번 주", month: "이번 달", year: "올해" };

const cleanLine = (v) => String(v ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
const cleanText = (v) =>
  String(v ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
const inline = (s, max = 200) => cleanLine(s).slice(0, max).replace(/`/g, "ˋ");

// 검색 결과가 질문과 관련 있는지 확인할 때 쓰는 흔한 지시어·시간 표현 (주제 핵심 낱말만 남긴다).
const RELEVANCE_STOP = new Set([
  "오늘", "어제", "지금", "현재", "실시간", "최신", "최근", "요즘", "이번", "금주", "금월", "올해", "내년",
  "알려줘", "알려", "주세요", "뭐야", "뭔가요", "뭔지", "무엇", "대해", "대한", "관련", "관련된", "관한",
  "검색", "검색해서", "찾아줘", "찾아", "배워", "배우", "학습", "웹", "웹에서", "정보", "설명", "설명해",
  "정리", "정리해", "해줘", "하고", "있는", "하는", "그리고", "그럼", "좀", "수", "것", "등", "및", "위해", "통해",
  "어떤", "어떻게", "언제", "어디", "누가", "왜", "몇", "인가요", "일까요", "있나요", "없나요",
  "얼마", "얼마해", "얼마야", "얼마예요", "얼마인가요", "얼마정도",
  "the", "and", "for", "with", "what", "is", "are", "how", "why", "who", "when", "where", "please", "tell", "me", "about",
  "latest", "recent", "today", "news", "info", "information", "search", "find", "learn", "learned",
]);
const KO_PARTICLE_RE = /(?:에서|으로|부터|까지|보다|처럼|하고|한테|에게|이랑|이나|은|는|이|가|을|를|의|에|로|와|과|도|만|요|까|해|야|죠|네)$/;

/**
 * 관련성 검사에 쓸 핵심 낱말. 붙여 쓴 영문/숫자와 한글을 나누고(A4000중고 → a4000, 중고),
 * 한글 조사·질문 꼬리를 떼어 낸다(가격이 → 가격, 얼마해 → 얼마).
 */
function relevanceTerms(query) {
  const out = [];
  const add = (t) => {
    const v = String(t ?? "").toLowerCase();
    if (v.length < 2 || RELEVANCE_STOP.has(v) || out.includes(v)) return;
    out.push(v);
  };
  for (const token of String(query ?? "").toLowerCase().match(/[a-z0-9가-힣]+/g) || []) {
    if (token.length < 2) continue;
    for (const part of token.match(/[a-z0-9]+|[가-힣]+/g) || [token]) {
      add(part);
      if (/^[가-힣]+$/.test(part)) {
        const stem = part.replace(KO_PARTICLE_RE, "");
        if (stem.length >= 2 && stem !== part) add(stem);
      }
    }
  }
  return out;
}

/** 검색 결과의 제목·요약·주소에 질문의 핵심 낱말이 하나라도 있어야 관련 있다고 본다. */
export function isRelevantWebResult(query, result) {
  const terms = Array.isArray(query) ? query : relevanceTerms(query);
  if (!terms.length) return true;
  const hay = cleanLine(`${result?.title ?? ""} ${result?.snippet ?? ""} ${result?.url ?? ""}`).toLowerCase();
  return terms.some((t) => hay.includes(String(t).toLowerCase()));
}

/** 같은 페이지인지 비교할 때 쓰는 주소 (해시·끝 슬래시 제거). */
export function canonicalSource(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    u.hash = "";
    return u.href.replace(/\/+$/, "");
  } catch {
    return s;
  }
}

export const MAX_SEARCH_ONLY_KNOWLEDGE = 60;
export const SEARCH_ONLY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function knowledgeTime(k) {
  const ms = Date.parse(k?.updatedAt || k?.at || "");
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * 페이지 대신 검색 요약만 저장된 비공개 지식(kind="search")을 정리한다.
 * 7일이 지난 항목과, 최신 MAX_SEARCH_ONLY_KNOWLEDGE개를 넘는 오래된 항목을 지운다.
 * 페이지 본문(kind="web")·공개 자료·직접 적은 노트는 건드리지 않는다.
 */
export function pruneSearchOnlyKnowledge(
  state,
  { now = () => new Date(), max = MAX_SEARCH_ONLY_KNOWLEDGE, maxAgeMs = SEARCH_ONLY_TTL_MS } = {},
) {
  if (!Array.isArray(state?.knowledge)) return 0;
  const nowValue = typeof now === "function" ? now() : now;
  const nowMs = (nowValue instanceof Date ? nowValue : new Date(nowValue ?? Date.now())).getTime();
  const isSnippet = (k) => k && k.kind === "search" && k.public !== true;
  const keep = [];
  let removed = 0;
  for (const k of state.knowledge) {
    if (isSnippet(k)) {
      const ts = knowledgeTime(k);
      if (Number.isFinite(nowMs) && ts > 0 && nowMs - ts > maxAgeMs) {
        removed += 1;
        continue;
      }
    }
    keep.push(k);
  }
  const snippets = keep.map((k, i) => ({ k, i })).filter(({ k }) => isSnippet(k));
  const cap = Math.max(0, Number.isFinite(Number(max)) ? Math.floor(Number(max)) : MAX_SEARCH_ONLY_KNOWLEDGE);
  if (snippets.length > cap) {
    const oldest = [...snippets].sort((a, b) => knowledgeTime(a.k) - knowledgeTime(b.k) || a.i - b.i).slice(0, snippets.length - cap);
    const drop = new Set(oldest.map((x) => x.k));
    for (const { k } of oldest) keep.splice(keep.indexOf(k), 1);
    removed += drop.size;
  }
  state.knowledge = keep;
  return removed;
}

/** 질문에 시간 표현이 있으면 검색 신선도 필터(day/week/month/year)를 고른다. */
export function inferRecency(text) {
  const s = String(text ?? "").toLowerCase();
  if (/(실시간|속보|방금|오늘|어제|지금|현재|긴급)/.test(s)) return "day";
  if (/(이번\s*주|금주|지난\s*주|최근\s*7일|일주일|7일)/.test(s)) return "week";
  if (/(이번\s*달|금월|지난\s*달|최근\s*한\s*달|한\s*달|30일)/.test(s)) return "month";
  if (/(올해|최근\s*1년|1년|일년)/.test(s)) return "year";
  if (/(최신|최근|요즘|근황|업데이트|출시|트렌드|변동|시세|환율|주가|날씨|뉴스)/.test(s)) return "month";
  return "";
}

const RECENCY_TOKENS = [
  [/^(?:오늘|어제|실시간|지금|현재|긴급)(?:\s+|$)/i, "day"],
  [/^(?:이번\s*주|금주|일주일|최근\s*7일|7일)(?:\s+|$)/i, "week"],
  [/^(?:이번\s*달|금월|한\s*달|최근\s*한\s*달|30일)(?:\s+|$)/i, "month"],
  [/^(?:올해|1년|일년|최근\s*1년)(?:\s+|$)/i, "year"],
  [/^(?:최신|최근|요즘)(?:\s+|$)/i, "month"],
];

/** `!학습 웹` 뒤의 [공개|비공개] [오늘|이번 주|이번 달|올해|최신] 옵션과 검색어를 나눈다. */
export function parseWebLearnArgs(raw) {
  let rest = String(raw ?? "").trim();
  let publicFlag = null;
  let recency = "";
  for (let i = 0; i < 4 && rest; i++) {
    const pub = /^(공개|public|비공개|private)(?:\s+|$)/i.exec(rest);
    if (pub) {
      publicFlag = /^(공개|public)$/i.test(pub[1]);
      rest = rest.slice(pub[0].length).trim();
      continue;
    }
    let matched = false;
    for (const [re, r] of RECENCY_TOKENS) {
      const m = re.exec(rest);
      if (m) {
        recency = r;
        rest = rest.slice(m[0].length).trim();
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }
  const topic = rest.replace(/\s+/g, " ").replace(/[?？]+$/, "").trim();
  return { topic, publicFlag, recency: recency || inferRecency(topic) };
}

/**
 * 실시간 웹 검색 → 상위 페이지 읽기 → 지식으로 저장(같은 출처는 갱신).
 * 페이지를 못 읽으면 검색 결과 요약을 kind:"search"로 저장한다. 저장 자체는 하지 않으므로 호출한 쪽이 save한다.
 */
export async function learnFromWeb(
  state,
  rawTopic,
  {
    recency = "",
    publicFlag = null,
    maxResults = 3,
    maxPages = 2,
    maxChars = 12000,
    by = "",
    now = () => new Date(),
    searchImpl = searchWeb,
    fetchPageImpl = fetchWebPage,
    translateImpl = null,
    includeForeign = true,
    requireRelevance = false,
    minPageChars = 0,
    minSnippetChars = 0,
  } = {},
) {
  const topic = cleanLine(rawTopic).slice(0, 200);
  if (topic.length < 2) return { ok: false, error: "검색할 주제를 2자 이상 적어 주세요." };
  if (!Array.isArray(state.knowledge)) state.knowledge = [];
  const pubFlag = publicFlag === true ? true : publicFlag === false ? false : null;
  const prunedSearchOnly = pruneSearchOnlyKnowledge(state, { now });
  const count = Math.max(1, Math.min(5, Number.isFinite(Number(maxResults)) ? Math.floor(Number(maxResults)) : 3));
  const maxFetch = Math.max(0, Math.min(count, Number.isFinite(Number(maxPages)) ? Math.floor(Number(maxPages)) : 2));
  const hasKorean = /[가-힣]/.test(topic);
  const validResults = (found) =>
    (Array.isArray(found?.results) ? found.results : []).filter((r) => r && typeof r.url === "string" && /^https?:\/\//i.test(r.url)).slice(0, count);
  const filteredResults = (found, query) => {
    // 한자가 섞인 중국어권 검색 결과는 제목·요약이 한국어 답변에 섞이지 않게 거른다.
    const list = validResults(found).filter((r) => !hasHanja(`${r.title ?? ""} ${r.snippet ?? ""}`));
    return requireRelevance ? list.filter((r) => isRelevantWebResult(query, r)) : list;
  };
  const runSearch = async (query, opts) => {
    try {
      return { found: await searchImpl(query, opts), error: null };
    } catch (e) {
      return { found: null, error: e };
    }
  };

  let original = null;
  let originalError = null;
  let foreign = null;
  let foreignError = null;
  let foreignQuery = "";
  if (!hasKorean) {
    // 이미 한국어가 아닌 주제는 전 세계 검색 결과를 바로 찾는다.
    const r = await runSearch(topic, { count, recency, locale: "global" });
    original = r.found;
    originalError = r.error;
  } else {
    const r = await runSearch(topic, { count, recency });
    original = r.found;
    originalError = r.error;
    if (includeForeign) {
      let translated = "";
      if (typeof translateImpl === "function") {
        try {
          translated = cleanLine(await translateImpl(topic)).replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").slice(0, 160);
        } catch {
          translated = "";
        }
        if (translated && (translated.length < 2 || /[가-힣]/.test(translated) || translated.toLowerCase() === topic.toLowerCase())) translated = "";
      }
      foreignQuery = translated || topic;
      let fr = await runSearch(foreignQuery, { count, recency, locale: "global" });
      // 최신순 필터를 걸었을 때 외국 자료가 없으면 필터를 풀고 한 번 더 찾는다
      if (recency && (!fr.found || !filteredResults(fr.found, foreignQuery).length)) {
        const retry = await runSearch(foreignQuery, { count, recency: "", locale: "global" });
        if (retry.found && filteredResults(retry.found, foreignQuery).length) fr = retry;
      }
      foreign = fr.found;
      foreignError = fr.error;
    }
  }
  const originalResults = filteredResults(original, topic);
  const foreignResults = filteredResults(foreign, foreignQuery || topic);
  if (!originalResults.length && !foreignResults.length) {
    const failed = !original && !foreign ? originalError || foreignError : originalError && !foreign ? originalError : foreignError && !original ? foreignError : null;
    if (failed) return { ok: false, error: `웹 검색에 실패했어요: ${cleanLine(failed?.message || failed).slice(0, 200)}`, query: topic, provider: "" };
    const hadAny = validResults(original).length + validResults(foreign).length > 0;
    return {
      ok: false,
      error: requireRelevance && hadAny ? "질문과 관련 있는 검색 결과를 찾지 못했어요." : "검색 결과를 찾지 못했어요.",
      query: topic,
      provider: original?.provider || foreign?.provider || "",
    };
  }
  // 원래 언어 결과와 외국어 검색 결과를 번갈아 합쳐 한국 자료와 외국 자료를 함께 쓰게 한다. 같은 URL은 한 번만.
  const results = [];
  const seenUrls = new Set();
  const maxLen = Math.max(originalResults.length, foreignResults.length);
  for (let i = 0; i < maxLen && results.length < count; i++) {
    for (const r of [originalResults[i], foreignResults[i]]) {
      if (!r || results.length >= count) continue;
      const url = canonicalSource(r.url);
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);
      results.push(r);
    }
  }
  const foreignUsed = results.filter((r) => foreignResults.includes(r)).length;
  const originalUsed = results.length - foreignUsed;
  const providerNames = [...new Set([original?.provider, foreign?.provider].filter(Boolean))];
  const found = {
    provider: providerNames.length ? providerNames.join(" + ") : "web",
    recencyApplied: !recency || (original?.recencyApplied !== false && (!foreign || foreign.recencyApplied !== false)),
  };

  // 검색 결과 자체가 요약(noFetch, 예: 네이버 가격비교)이면 페이지를 읽지 않고 그 요약을 쓴다.
  const fetchTargets = results.filter((r) => !r?.noFetch).slice(0, maxFetch);
  const fetched = await Promise.all(
    fetchTargets.map(async (r) => {
      try {
        const page = await fetchPageImpl(r.url, { maxChars });
        return { result: r, page };
      } catch (e) {
        return { result: r, page: null, error: e };
      }
    }),
  );
  const fetchedByResult = new Map(fetched.map((f) => [f.result, f]));

  const nowValue = typeof now === "function" ? now() : now;
  const at = (nowValue instanceof Date ? nowValue : new Date(nowValue ?? Date.now())).toISOString();
  let added = 0;
  let updated = 0;
  let failedPages = 0;
  const entries = [];

  const store = (r, page) => {
    const source = canonicalSource(page?.url || r.url);
    if (!source) return;
    const title = cleanLine(page?.title || r.title || source).slice(0, 120) || `웹: ${topic}`;
    const body = (page ? cleanText(page.text) : cleanLine(r.snippet)).slice(0, 30_000);
    if (!body) return;
    const minLen = page ? Math.max(0, Number(minPageChars) || 0) : Math.max(0, Number(minSnippetChars) || 0);
    if (body.length < minLen) return;
    const kind = page ? "web" : "search";
    const existing = state.knowledge.find((k) => k && k.kind !== "file" && canonicalSource(k.source) === source);
    if (existing) {
      // 이미 페이지 본문을 읽어 둔 자료는 검색 요약만 다시 들어와도 요약으로 덮어쓰지 않는다.
      const keepFullPage = existing.kind === "web" && !page;
      if (!keepFullPage) {
        existing.title = title;
        existing.text = body;
        existing.kind = kind;
        existing.source = source;
      }
      existing.updatedAt = at;
      if (pubFlag !== null) existing.public = pubFlag;
      updated += 1;
      entries.push({
        title: keepFullPage ? existing.title : title,
        source,
        kind: existing.kind,
        chars: keepFullPage ? existing.text.length : body.length,
        updated: true,
        public: existing.public === true,
      });
      return;
    }
    const res = addKnowledge(state, { title, text: body, source, kind, public: pubFlag === true, by: String(by ?? "").slice(0, 32), at });
    if (res.ok) {
      added += 1;
      entries.push({ title, source, kind, chars: res.entry.text.length, updated: false, public: res.entry.public === true });
    }
  };

  for (const r of results) {
    const f = fetchedByResult.get(r) || { result: r, page: null };
    let page = f.page;
    if (f.error) failedPages += 1;
    const pageText = page ? cleanText(page.text) : "";
    if (!pageText) {
      page = null;
    } else if (pageText.length < 40 && cleanLine(f.result.snippet).length > pageText.length) {
      page = null; // 페이지가 거의 비어 있으면 더 긴 검색 요약을 쓴다
    }
    store(f.result, page);
  }

  if (!added && !updated) {
    return { ok: false, error: "검색 결과에서 저장할 내용을 찾지 못했어요.", query: topic, provider: found?.provider || "", failedPages };
  }
  const publicState = entries.every((e) => e.public) ? true : entries.some((e) => e.public) ? "mixed" : false;
  return {
    ok: true,
    query: topic,
    provider: found?.provider || "web",
    recency,
    recencyApplied: found?.recencyApplied !== false,
    added,
    updated,
    entries,
    totalResults: results.length,
    failedPages,
    prunedSearchOnly,
    public: publicState,
    at,
    foreignQuery: foreignUsed > 0 ? foreignQuery : "",
    foreignCount: foreignUsed,
    originalCount: originalUsed,
  };
}

/** `!학습 웹`·`검색해서 배워:` 결과를 디스코드 답장으로 만든다. */
export function formatWebLearnResult(r) {
  const pubText = r.public === true ? "공개" : r.public === "mixed" ? "일부 공개" : "비공개";
  const rec = r.recency ? ` · ${RECENCY_LABEL[r.recency] || r.recency} 기준` : "";
  const lines = [
    `🌐 **실시간 웹 학습 완료** — "${inline(r.query, 100)}"`,
    `• 새로 ${r.added}개 · 갱신 ${r.updated}개 · ${pubText} · ${inline(r.provider || "web", 40)}${rec}${r.recency && r.recencyApplied === false ? " (검색 엔진 최신순 필터 미지원)" : ""}`,
  ];
  if (r.failedPages) lines.push(`• 페이지 읽기 실패 ${r.failedPages}개는 검색 요약으로 저장했어요.`);
  if (r.foreignCount > 0 && r.foreignQuery) lines.push(`• 외국 자료도 함께 검색: "${inline(r.foreignQuery, 80)}" (${r.foreignCount}개 포함)`);
  if (r.topic) {
    const q = Number(r.topic.queue) > 0 ? ` · 심화 질문 ${r.topic.queue}개 대기` : "";
    lines.push(`• 관심 주제 ${r.topic.added ? "자동 등록" : "갱신"}: **${inline(r.topic.topic, 80)}** (${formatEveryMin(r.topic.everyMin)}마다 배경 학습${q})`);
  }
  r.entries.slice(0, 5).forEach((e, i) => {
    lines.push(`${i + 1}. ${e.updated ? "♻️" : "🆕"} **${inline(e.title, 100)}** (${e.kind === "web" ? "페이지" : "검색 요약"}, ${e.chars}자)\n   ${inline(e.source, 200)}`);
  });
  if (r.entries.length > 5) lines.push(`… 외 ${r.entries.length - 5}개`);
  lines.push("-# 질문할 때 이 자료를 찾아 출처와 함께 답해요. 공개 범위는 `!학습 자료 공개 번호`로 바꿀 수 있어요.");
  return lines.join("\n");
}

const FRESH_RE = /(최신|오늘|어제|지금|현재|실시간|속보|뉴스|시세|가격|환율|주가|날씨|출시|업데이트|버전|순위|일정|결과|근황|트렌드|변동|202[4-9])/;
const QUESTION_RE = /(?:\?|？|(?:뭐|뭔|무슨|왜|어떻게|어디|언제|누가|누구|몇|얼마|인가|일까|인지|한가|할까|될까|알려|알고\s*싶|뜻|의미|차이|방법|이유|정리해|설명해|모르겠|모르는데))/;
const REFERENCE_RE = /^(?:내|내가|나의|우리|아까|방금|위에|앞서|이전에|이거|저거|그거)(?:\s|$)|(?:아까|방금|위에|앞서)\s|(?:한|했던)\s*(?:작업|일)|(?:기억해|기억\s*보여|대화\s*요약|예약\s*(?:목록|추가|삭제)|작업\s*폴더|이\s*(?:코드|파일|프로젝트|저장소))/;
const CODE_RE = /(코드|함수|에러|오류|버그|파일|폴더|테스트|구현|수정|고쳐|만들|설치|실행|커밋|깃|git|npm|node|스크립트|로그|설정|디스코드|봇|서버|리팩터|클래스|변수|import|export)/i;
const TASK_VERB_RE = /(고쳐|만들|커밋|푸시|설치|실행|삭제해|추가해|리팩터)/;
const PERSONAL_SCHEDULE_RE = /(?:오늘|이번|다음)\s*(?:일정|할\s*일|예약|작업)|(?:일정|할\s*일|예약)\s*(?:알려|뭐|보여|있어)/;

/**
 * 소유자 대화에서 실시간 웹 학습이 필요한지 판단한다.
 * 최신·시간 표현이 있거나, 아는 자료가 없는 질문이면 검색한다. 개인 기억·작업 폴더·코딩 작업 명령은 건드리지 않는다.
 */
export function planAutoWebLearning(text, state) {
  const rawText = String(text ?? "");
  const raw = cleanLine(rawText);
  if (!raw || raw.startsWith("!") || raw.length < 4 || raw.length > 180) return null;
  if (/\n/.test(rawText) || rawText.includes("```")) return null;
  if (/^(?:배워|알아둬|학습|정정)\s*[:：]/.test(raw)) return null;
  if (REFERENCE_RE.test(raw) || PERSONAL_SCHEDULE_RE.test(raw) || TASK_VERB_RE.test(raw)) return null;
  const recency = inferRecency(raw);
  const fresh = recency !== "" || FRESH_RE.test(raw);
  const question = QUESTION_RE.test(raw);
  if (!fresh && !question) return null;
  if (!fresh) {
    if (CODE_RE.test(raw)) return null;
    if (hasKnowledgeFor(state, raw)) return null;
  }
  const query = raw.replace(/[?？!。.]+$/g, "").replace(/\s+/g, " ").trim();
  if (query.length < 3) return null;
  return { query, recency, explicit: false };
}

/**
 * 소유자 질문을 받을 때마다 자동 웹 학습을 실행하는 함수를 만든다.
 * 같은 질문은 cooldownMs 동안 다시 검색하지 않고, 동시에 같은 검색을 두 번 하지 않는다.
 */
export function createAutoWebLearner({
  learn = learnFromWeb,
  plan = planAutoWebLearning,
  save = () => {},
  log = () => {},
  now = () => Date.now(),
  cooldownMs = 10 * 60_000,
  maxCache = 200,
  by = "auto",
} = {}) {
  const last = new Map();
  const running = new Set();
  return async function autoLearnFromWeb(state, text) {
    let p = null;
    try {
      p = plan(text, state);
    } catch {
      p = null;
    }
    if (!p || !p.query) return null;
    const key = `${p.recency || "any"}:${String(p.query).toLowerCase()}`;
    const nowMs = typeof now === "function" ? Number(now()) : Date.now();
    if (running.has(key)) return null;
    const prev = last.get(key);
    if (prev !== undefined && nowMs - prev < cooldownMs) return null;
    running.add(key);
    try {
      const r = await learn(state, p.query, { recency: p.recency || "", publicFlag: null, maxResults: 3, maxPages: 2, by: cleanLine(by).slice(0, 32) || "auto" });
      if (r && r.ok) {
        last.delete(key);
        last.set(key, typeof now === "function" ? Number(now()) : Date.now());
        while (last.size > maxCache) last.delete(last.keys().next().value);
        try {
          await save();
        } catch (e) {
          log("warn", `실시간 웹 학습을 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
        }
        log("info", `실시간 웹 학습: "${cleanLine(p.query).slice(0, 80)}" · 새로 ${r.added} · 갱신 ${r.updated} (${cleanLine(r.provider || "web")})`);
      } else if (r && r.ok === false) {
        log("warn", `실시간 웹 학습 실패: ${cleanLine(r.error || "알 수 없는 오류").slice(0, 160)}`);
      }
      return r;
    } catch (e) {
      log("warn", `실시간 웹 학습 오류: ${cleanLine(e?.message || e).slice(0, 160)}`);
      return null;
    } finally {
      running.delete(key);
    }
  };
}

// ── 관심 주제(백그라운드 학습)와 학습 활동 기록 ──────────────────
export const TOPIC_DEFAULT_MIN = 360; // 직접 추가한 주제 기본: 6시간
export const TOPIC_AUTO_MIN = 720; // 질문·웹 학습으로 자동 등록된 주제: 12시간
export const MAX_WEB_TOPICS = 30;
export const MAX_AUTO_TOPICS = 12;
export const TOPIC_QUEUE_MAX = 24;
export const TOPIC_SEARCHED_MAX = 64;

// 자동 관심 주제로 삼기엔 잡담·명령문인 표현 (예: "실시간으로 학습하고 배우면 돼", "같이 학습하고 배워줘")
const TOPIC_NOISE_RE = /(?:같이|함께)\s*(?:학습|배우|공부|검색|알아보)|(?:학습|배우|공부|검색|알아보|정리|설명)(?:하고|해|하자|할래|해\s*줘|해\s*주세요|하면|배워|줘)|(?:배워|배워\s*줘|배워\s*주세요|학습해|공부해|검색해|알아봐|찾아봐|해\s*줘|해\s*주세요|하자|할래)(?:[?.!。]*)$/;
const TOPIC_META_ONLY_RE = /^(?:학습|공부|검색|배움|배워|배우기|알아보기|테스트|test|안녕|고마워|ㅋㅋ+|ㅎㅎ+)(?:\s*(?:해\s*줘|하자|할래|배워|줘|좀))*$/i;

/** 질문·웹 학습에서 자동으로 관심 주제를 만들 때, 잡담·명령문은 걸러 낸다. */
export function isNoisyAutoTopic(raw) {
  const topic = cleanLine(raw);
  if (!topic) return true;
  if (TOPIC_META_ONLY_RE.test(topic)) return true;
  return TOPIC_NOISE_RE.test(topic);
}

// 관심 주제를 계속 심화 학습할 때 붙이는 검색 각도 (같은 주제라도 새 자료가 쌓이도록)
const TOPIC_ANGLES = [
  "개념 정리", "원리", "역사", "유래", "사례", "종류", "원인", "과정", "효과", "장단점",
  "비교", "통계", "전망", "최신 동향", "전문가 의견", "초보 가이드", "자주 묻는 질문", "문제점", "해결 방법", "관련 용어",
  "추천", "후기", "분석", "배경", "활용법", "주의사항", "대안", "정책", "트렌드", "심화",
];
const TOPIC_TRIM_HEAD = /^(?:오늘|어제|실시간|지금|현재|최신|최근|이번\s*주|이번\s*달|올해)\s+/i;
const TOPIC_TRIM_TAIL = /\s*(?:알려줘|알려\s*주세요|설명해줘|설명해\s*주세요|정리해줘|검색해줘|찾아줘|뭐야|뭔가요|인가요|일까요|일까|궁금해)[?.!。]*$/i;

/** 관심 주제에서 검색어를 만들 때 쓰는 핵심 주제 (앞의 시간 표현·뒤의 요청 표현을 뗀다). */
export function topicBase(raw) {
  let s = cleanLine(raw);
  for (let i = 0; i < 3; i++) {
    const next = s.replace(TOPIC_TRIM_HEAD, "").replace(TOPIC_TRIM_TAIL, "").replace(/[?？!。]+$/g, "").trim();
    if (next === s) break;
    s = next;
  }
  return s || cleanLine(raw);
}

/** 새로 읽은 페이지 제목에서 다음에 검색해 볼 만한 말을 뽑는다 (사이트 이름 꼬리는 뗀다). */
function titleToQuery(title) {
  let s = cleanLine(title);
  s = (s.split(/\s+[|｜\-–—:·]\s+|\s*[|｜]\s*/)[0] || s).replace(/^["'“”‘’\[【(]+|[\]】)"'“”‘’]+$/g, "").replace(/\s+/g, " ").trim();
  if (s.length < 4 || s.length > 80) return "";
  if (/^(home|홈|뉴스|로그인|error|not found|access denied|404|500|weather|accuweather)$/i.test(s)) return "";
  return s;
}

function markTopicSearched(topic, query) {
  if (!Array.isArray(topic.searched)) topic.searched = [];
  const q = cleanLine(query).slice(0, 120);
  if (!q) return;
  const key = q.toLowerCase();
  if (!topic.searched.some((x) => String(x).toLowerCase() === key) && topic.searched.length < TOPIC_SEARCHED_MAX) topic.searched.push(q);
}

/**
 * 주제의 심화 검색 대기열을 채운다. 검색 각도(개념·역사·사례·최신 동향 등)와 새 페이지 제목에서
 * 아직 해 보지 않은 검색어를 골라 최대 24개까지 쌓는다. 실제 검색은 최대 64개까지만 한다.
 */
export function enqueueTopicExpansion(topic, { extraTitles = [] } = {}) {
  if (!topic || typeof topic.topic !== "string") return 0;
  if (!Array.isArray(topic.queue)) topic.queue = [];
  if (!Array.isArray(topic.searched)) topic.searched = [];
  const norm = (s) => cleanLine(s).toLowerCase();
  const known = new Set([...topic.queue, ...topic.searched].map(norm));
  if (norm(topic.topic)) known.add(norm(topic.topic));
  const base = topicBase(topic.topic);
  known.add(norm(base));
  const candidates = [];
  // 새 페이지 제목에서 나온 질문을 먼저 넣어, 읽은 자료에서 이어지는 주제로 자연스럽게 확장되게 한다.
  for (const title of Array.isArray(extraTitles) ? extraTitles : []) {
    const q = titleToQuery(title);
    if (q) candidates.push(q);
  }
  for (const angle of TOPIC_ANGLES) candidates.push(`${base} ${angle}`);
  for (const angle of ["핵심 요약", "예시", "쉽게 설명"]) candidates.push(`${base} ${angle}`);
  let added = 0;
  for (const c of candidates) {
    if (topic.queue.length >= TOPIC_QUEUE_MAX) break;
    if (topic.searched.length + topic.queue.length >= TOPIC_SEARCHED_MAX) break;
    const query = cleanLine(c).slice(0, 120);
    const key = norm(query);
    if (query.length < 3 || known.has(key)) continue;
    known.add(key);
    topic.queue.push(query);
    added += 1;
  }
  return added;
}

export function formatEveryMin(min) {
  const n = Math.max(15, Math.min(10080, Math.floor(Number(min) || TOPIC_DEFAULT_MIN)));
  if (n % 1440 === 0) return `${n / 1440}일`;
  if (n % 60 === 0) return `${n / 60}시간`;
  return `${n}분`;
}

/** `!학습 주제 추가` 뒤의 [공개|비공개] [30분|1시간|6시간|12시간|매일] 주제를 나눈다. */
export function parseWebTopicArgs(raw) {
  let rest = String(raw ?? "").trim();
  let publicFlag = null;
  let everyMin = null;
  for (let i = 0; i < 4 && rest; i++) {
    const pub = /^(공개|public|비공개|private)(?:\s+|$)/i.exec(rest);
    if (pub) {
      publicFlag = /^(공개|public)$/i.test(pub[1]);
      rest = rest.slice(pub[0].length).trim();
      continue;
    }
    const iv = /^(?:매\s*)?(\d+)\s*(분|시간|일)(?:\s+|$)|^(매시간|매일|매주)(?:\s+|$)/i.exec(rest);
    if (iv) {
      let minutes = null;
      if (iv[2]) {
        const n = Number(iv[1]);
        minutes = iv[2] === "분" ? n : iv[2] === "시간" ? n * 60 : n * 1440;
      } else {
        minutes = iv[3] === "매시간" ? 60 : iv[3] === "매일" ? 1440 : 10080;
      }
      if (!Number.isFinite(minutes) || minutes < 15 || minutes > 10080) {
        return { error: "관심 주제 학습 간격은 15분~7일(10080분) 사이로 적어 주세요." };
      }
      everyMin = Math.floor(minutes);
      rest = rest.slice(iv[0].length).trim();
      continue;
    }
    break;
  }
  const topic = rest.replace(/\s+/g, " ").trim();
  return { topic, publicFlag, everyMin: everyMin ?? TOPIC_DEFAULT_MIN, recency: inferRecency(topic) };
}

/**
 * 관심 주제를 추가하거나 설정을 바꾼다. auto=true는 질문·웹 학습이 성공했을 때 조용히 등록하는 자동 주제.
 * 자동 주제는 최대 8개(가장 오래된 것부터 교체), 전체 주제는 최대 30개.
 */
export function addWebTopic(
  state,
  rawTopic,
  { everyMin, publicFlag = null, recency = "", auto = false, by = "", now = new Date().toISOString(), lastRun = null } = {},
) {
  const topic = cleanLine(rawTopic).slice(0, 100);
  if (topic.length < 2) return { ok: false, error: "관심 주제는 2자 이상 적어 주세요." };
  if (auto === true && isNoisyAutoTopic(topic)) return { ok: false, error: "잡담이나 명령문은 자동 관심 주제로 등록하지 않아요." };
  if (!Array.isArray(state.topics)) state.topics = [];
  const isAuto = auto === true;
  const fallbackMin = isAuto ? TOPIC_AUTO_MIN : TOPIC_DEFAULT_MIN;
  const minutes = Number.isFinite(Number(everyMin)) ? Math.max(15, Math.min(10080, Math.floor(Number(everyMin)))) : fallbackMin;
  const pub = publicFlag === true ? true : publicFlag === false ? false : null;
  const rec = ["day", "week", "month", "year"].includes(recency) ? recency : "";
  const stamp = cleanLine(now).slice(0, 40) || new Date().toISOString();
  const existing = state.topics.find((t) => t && typeof t.topic === "string" && t.topic.toLowerCase() === topic.toLowerCase());
  if (existing) {
    if (rec) existing.recency = rec;
    if (pub !== null) existing.public = pub;
    if (!isAuto) {
      existing.auto = false;
      existing.everyMin = minutes;
      existing.by = cleanLine(by).slice(0, 32) || existing.by || "";
    }
    if (lastRun !== null && lastRun !== undefined) existing.lastRun = cleanLine(lastRun).slice(0, 40);
    return { ok: true, added: false, topic: existing };
  }
  if (isAuto) {
    const autos = state.topics.filter((t) => t.auto === true);
    if (autos.length >= MAX_AUTO_TOPICS) {
      autos.sort((a, b) => Date.parse(a.lastRun || a.at || 0) - Date.parse(b.lastRun || b.at || 0));
      const idx = state.topics.indexOf(autos[0]);
      if (idx >= 0) state.topics.splice(idx, 1);
    }
    if (state.topics.length >= MAX_WEB_TOPICS) return { ok: false, error: "관심 주제가 가득 차서 자동 주제를 더하지 못했어요." };
  } else if (state.topics.length >= MAX_WEB_TOPICS) {
    return { ok: false, error: `관심 주제는 최대 ${MAX_WEB_TOPICS}개까지 등록할 수 있어요.` };
  }
  const entry = {
    topic,
    recency: rec,
    public: pub,
    everyMin: minutes,
    auto: isAuto,
    by: cleanLine(by).slice(0, 32),
    at: stamp,
    lastRun: lastRun === null || lastRun === undefined ? "" : cleanLine(lastRun).slice(0, 40),
    lastCount: 0,
    lastError: "",
    lastQuery: "",
    expansions: 0,
    queue: [],
    searched: [],
  };
  state.topics.push(entry);
  return { ok: true, added: true, topic: entry };
}

/** !학습 활동에 남길 최근 학습 기록을 더한다 (최대 40건). */
export function recordLearningActivity(state, entry = {}) {
  if (!Array.isArray(state.activity)) state.activity = [];
  const item = {
    at: cleanLine(entry.at || new Date().toISOString()).slice(0, 40),
    event: ["topic", "question", "web"].includes(entry.event) ? entry.event : "web",
    topic: cleanLine(entry.topic).slice(0, 120),
    added: Number.isFinite(Number(entry.added)) ? Math.max(0, Math.min(9999, Math.floor(Number(entry.added)))) : 0,
    updated: Number.isFinite(Number(entry.updated)) ? Math.max(0, Math.min(9999, Math.floor(Number(entry.updated)))) : 0,
    ok: entry.ok !== false,
    note: cleanLine(entry.note).slice(0, 160),
  };
  if (!item.topic) return;
  state.activity.push(item);
  if (state.activity.length > 40) state.activity.splice(0, state.activity.length - 40);
}

export function formatWebTopics(state) {
  const topics = Array.isArray(state?.topics) ? state.topics : [];
  const usage =
    "추가: `!학습 주제 추가 [공개] [30분|1시간|6시간|12시간|매일] 주제` · 삭제: `!학습 주제 삭제 번호`\n" +
    "-# 관심 주제는 말을 걸지 않아도 백그라운드에서 주기적으로 다시 검색해 새 자료를 배웁니다. 질문·웹 학습으로 자동 등록된 주제는 12시간마다 갱신돼요.";
  const header = `🎯 **관심 주제 (${topics.length}개 / 최대 ${MAX_WEB_TOPICS})**`;
  if (!topics.length) return `${header}\n아직 관심 주제가 없어요. 예: \`!학습 주제 추가 1시간 최신 환율\`\n\n${usage}`;
  const lines = topics.map((t, i) => {
    const pub = t.public === true ? "🌐 공개" : t.public === false ? "🔒 비공개" : "🔒 새 자료 비공개";
    const last = t.lastRun ? ` · 마지막 ${inline(t.lastRun, 20).replace("T", " ").slice(5, 16)}` : " · 아직 학습 전";
    const cnt = t.lastCount ? ` · ${t.lastCount}개` : "";
    const expand = Number(t.expansions) > 0 || (Array.isArray(t.queue) && t.queue.length > 0) ? ` · 심화 ${Number(t.expansions) || 0}회${Array.isArray(t.queue) && t.queue.length ? ` (대기 ${t.queue.length})` : ""}` : "";
    const lastQ = t.lastQuery && t.lastQuery.toLowerCase() !== t.topic.toLowerCase() ? ` · 최근 검색: ${inline(t.lastQuery, 60)}` : "";
    const err = t.lastError ? ` · ⚠️ ${inline(t.lastError, 80)}` : "";
    return `${i + 1}. **${inline(t.topic, 100)}** · ${formatEveryMin(t.everyMin)}마다 · ${pub}${t.auto ? " · 자동" : ""}${last}${cnt}${expand}${lastQ}${err}`;
  });
  return `${header}\n${lines.join("\n")}\n\n${usage}`;
}

export function formatLearningActivity(state, { max = 15 } = {}) {
  const items = Array.isArray(state?.activity) ? state.activity : [];
  const header = `📜 **최근 학습 활동 (${items.length}건)**`;
  if (!items.length) return `${header}\n아직 기록된 학습 활동이 없어요. 웹 학습·백그라운드 학습이 돌면 여기에 쌓입니다.`;
  const lines = [...items]
    .reverse()
    .slice(0, Math.max(1, max))
    .map((a) => {
      const when = a.at ? inline(a.at, 20).replace("T", " ").slice(5, 16) : "";
      const kind = a.event === "question" ? "질문" : a.event === "topic" ? "주제" : "웹";
      const result = a.ok ? `새로 ${a.added} · 갱신 ${a.updated}` : `실패: ${inline(a.note, 100)}`;
      const note = a.ok && a.note ? ` · ${inline(a.note, 80)}` : "";
      return `- ${when ? `[${when}] ` : ""}${kind} · **${inline(a.topic, 80)}** — ${result}${note}`;
    });
  return `${header}\n${lines.join("\n")}\n-# 최근 ${items.length}건까지 learning.json에 저장됩니다.`;
}

/**
 * 말을 걸지 않아도 주기적으로 도는 배경 학습기.
 * 우선순위: 직접 추가한 관심 주제(주기 도래) → 복습 후보 질문 → 자동 등록 주제.
 * 한 번에 batchSize개까지 처리하고, 진행 중이면 다음 호출은 건너뛴다.
 */
export function createBackgroundWebLearner({ learn = learnFromWeb, save = () => {}, log = () => {}, now = () => new Date(), batchSize = 2 } = {}) {
  let running = false;
  return {
    async runCycle(state) {
      if (running) return { skipped: true, processed: [] };
      running = true;
      try {
        if (!state || typeof state !== "object") return { skipped: false, processed: [] };
        if (!Array.isArray(state.topics)) state.topics = [];
        if (!Array.isArray(state.questions)) state.questions = [];
        if (!Array.isArray(state.activity)) state.activity = [];
        let changed = false;
        // 예전에 자동 등록된 잡담·명령문 주제는 다음 주기부터 정리한다 (직접 추가한 주제는 건드리지 않는다).
        const noisyAuto = state.topics.filter((t) => t && t.auto === true && isNoisyAutoTopic(t.topic));
        if (noisyAuto.length) {
          state.topics = state.topics.filter((t) => !noisyAuto.includes(t));
          changed = true;
          log("info", `배경 학습: 잡음 자동 주제 ${noisyAuto.length}개 정리`);
        }
        const nowValue = typeof now === "function" ? now() : now;
        const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue ?? Date.now());
        const nowMs = nowDate.getTime();
        const nowIso = nowDate.toISOString();
        const limit = Math.max(1, Math.min(5, Number.isFinite(Number(batchSize)) ? Math.floor(Number(batchSize)) : 2));
        const ageOf = (t) => {
          const at = Date.parse(t.lastRun || t.at || 0);
          return Number.isFinite(at) ? at : 0;
        };
        const baseDue = (t) => {
          const last = Date.parse(t.lastRun || "");
          return !t.lastRun || !Number.isFinite(last) || nowMs - last >= Math.max(15, Number(t.everyMin) || 360) * 60_000;
        };
        const due = state.topics.filter((t) => {
          if (!t || !t.topic) return false;
          if (baseDue(t)) return true;
          return Array.isArray(t.queue) && t.queue.length > 0; // 기본 갱신 때가 아니어도 심화 대기열이 있으면 조금씩 계속 배운다
        });
        const queue = [];
        // ① 직접 추가한 주제의 기본 갱신(주기 도래) → ② 복습 후보 질문 → ③ 자동 주제·심화 대기열(오래된 순)
        for (const t of due.filter((t) => !t.auto && baseDue(t)).sort((a, b) => ageOf(a) - ageOf(b))) queue.push({ kind: "topic", topic: t });
        for (const q of state.questions) {
          if (!q || !q.text) continue;
          const last = Date.parse(q.lastTryAt || 0);
          if (Number.isFinite(last) && nowMs - last < 30 * 60_000) continue; // 실패한 질문은 30분 뒤에 다시 시도
          queue.push({ kind: "question", q });
        }
        for (const t of due.filter((t) => t.auto || !baseDue(t)).sort((a, b) => ageOf(a) - ageOf(b))) queue.push({ kind: "topic", topic: t });
        const todo = queue.slice(0, limit);
        const processed = [];
        if (!todo.length) {
          if (changed) {
            try {
              await save();
            } catch (e) {
              log("warn", `배경 학습을 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
            }
          }
          return { skipped: false, processed };
        }

        for (const item of todo) {
          if (item.kind === "topic") {
            const t = item.topic;
            if (!Array.isArray(t.queue)) t.queue = [];
            if (!Array.isArray(t.searched)) t.searched = [];
            const expanded = t.queue.length > 0;
            const query = expanded ? t.queue.shift() : t.topic;
            if (expanded) markTopicSearched(t, query);
            const recency = expanded ? (/(최신|최근|요즘)/.test(query) ? "month" : "") : t.recency || "";
            let r;
            try {
              r = await learn(state, query, {
                recency,
                publicFlag: t.public === true ? true : t.public === false ? false : null,
                maxResults: 3,
                maxPages: 2,
                by: "background",
              });
            } catch (e) {
              r = { ok: false, error: cleanLine(e?.message || e).slice(0, 200) };
            }
            t.lastRun = nowIso;
            t.lastQuery = cleanLine(query).slice(0, 120);
            const kindLabel = expanded ? "심화" : "주제";
            if (r && r.ok) {
              t.lastCount = (r.added || 0) + (r.updated || 0);
              t.lastError = "";
              if (expanded) t.expansions = Math.min(9999, (Number(t.expansions) || 0) + 1);
              enqueueTopicExpansion(t, { extraTitles: (Array.isArray(r.entries) ? r.entries : []).map((e) => e?.title).filter(Boolean) });
              recordLearningActivity(state, {
                at: nowIso, event: "topic", topic: t.topic, added: r.added || 0, updated: r.updated || 0, ok: true, note: `${r.provider || "web"}${expanded ? " · 심화" : ""}`,
              });
              log("info", `배경 학습(${kindLabel}): "${cleanLine(t.topic).slice(0, 80)}"${expanded ? ` ← "${cleanLine(query).slice(0, 60)}"` : ""} · 새로 ${r.added || 0} · 갱신 ${r.updated || 0} (${cleanLine(r.provider || "web")})`);
              processed.push({ kind: "topic", topic: t.topic, query, expanded, ok: true, added: r.added || 0, updated: r.updated || 0 });
            } else {
              t.lastCount = 0;
              t.lastError = cleanLine(r?.error || "알 수 없는 오류").slice(0, 200);
              recordLearningActivity(state, { at: nowIso, event: "topic", topic: t.topic, added: 0, updated: 0, ok: false, note: t.lastError });
              log("warn", `배경 학습 실패(${kindLabel}): "${cleanLine(t.topic).slice(0, 80)}"${expanded ? ` ← "${cleanLine(query).slice(0, 60)}"` : ""} — ${t.lastError}`);
              processed.push({ kind: "topic", topic: t.topic, query, expanded, ok: false, error: t.lastError });
            }
            changed = true;
          } else {
            const q = item.q;
            q.tries = Math.min(999, (Number(q.tries) || 0) + 1);
            q.lastTryAt = nowIso;
            let r;
            try {
              r = await learn(state, q.text, { recency: inferRecency(q.text), publicFlag: null, maxResults: 3, maxPages: 2, by: "background" });
            } catch (e) {
              r = { ok: false, error: cleanLine(e?.message || e).slice(0, 200) };
            }
            if (r && r.ok) {
              const idx = state.questions.indexOf(q);
              if (idx >= 0) state.questions.splice(idx, 1);
              const resolved = addWebTopic(state, q.text, { recency: inferRecency(q.text), publicFlag: null, auto: true, by: "background", now: nowIso, lastRun: nowIso });
              if (resolved.ok) enqueueTopicExpansion(resolved.topic, { extraTitles: (Array.isArray(r.entries) ? r.entries : []).map((e) => e?.title).filter(Boolean) });
              recordLearningActivity(state, {
                at: nowIso, event: "question", topic: q.text, added: r.added || 0, updated: r.updated || 0, ok: true, note: "복습 후보 질문을 웹에서 배움",
              });
              log("info", `배경 학습(질문 해결): "${cleanLine(q.text).slice(0, 80)}" · 새로 ${r.added || 0} · 갱신 ${r.updated || 0}`);
              processed.push({ kind: "question", topic: q.text, ok: true, added: r.added || 0, updated: r.updated || 0 });
            } else {
              const err = cleanLine(r?.error || "알 수 없는 오류").slice(0, 200);
              log("warn", `배경 학습 실패(질문): "${cleanLine(q.text).slice(0, 80)}" — ${err}`);
              processed.push({ kind: "question", topic: q.text, ok: false, error: err });
            }
            changed = true;
          }
        }
        if (changed) {
          try {
            await save();
          } catch (e) {
            log("warn", `배경 학습을 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
          }
        }
        return { skipped: false, processed };
      } finally {
        running = false;
      }
    },
  };
}
