// 실시간 웹 학습: 공개 웹 검색과 페이지 읽기 결과를 지식(learning.json)으로 저장한다.
// 검색·페이지 읽기는 web-tools.js의 SSRF·크기·시간 제한을 그대로 쓰고, 저장한 내용은 참고 자료로만 쓴다.
import { addKnowledge, hasKnowledgeFor } from "./learning.js";
import { fetchWebPage, searchWeb } from "./web-tools.js";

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
  } = {},
) {
  const topic = cleanLine(rawTopic).slice(0, 200);
  if (topic.length < 2) return { ok: false, error: "검색할 주제를 2자 이상 적어 주세요." };
  if (!Array.isArray(state.knowledge)) state.knowledge = [];
  const pubFlag = publicFlag === true ? true : publicFlag === false ? false : null;
  const count = Math.max(1, Math.min(5, Number.isFinite(Number(maxResults)) ? Math.floor(Number(maxResults)) : 3));
  const maxFetch = Math.max(0, Math.min(count, Number.isFinite(Number(maxPages)) ? Math.floor(Number(maxPages)) : 2));
  let found;
  try {
    found = await searchImpl(topic, { count, recency });
  } catch (e) {
    return { ok: false, error: `웹 검색에 실패했어요: ${cleanLine(e?.message || e).slice(0, 200)}`, query: topic, provider: "" };
  }
  const results = (Array.isArray(found?.results) ? found.results : [])
    .filter((r) => r && typeof r.url === "string" && /^https?:\/\//i.test(r.url))
    .slice(0, count);
  if (!results.length) return { ok: false, error: "검색 결과를 찾지 못했어요.", query: topic, provider: found?.provider || "" };

  const fetched = await Promise.all(
    results.slice(0, maxFetch).map(async (r) => {
      try {
        const page = await fetchPageImpl(r.url, { maxChars });
        return { result: r, page };
      } catch (e) {
        return { result: r, page: null, error: e };
      }
    }),
  );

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
    const kind = page ? "web" : "search";
    const existing = state.knowledge.find((k) => k && k.kind !== "file" && canonicalSource(k.source) === source);
    if (existing) {
      existing.title = title;
      existing.text = body;
      existing.kind = kind;
      existing.source = source;
      existing.updatedAt = at;
      if (pubFlag !== null) existing.public = pubFlag;
      updated += 1;
      entries.push({ title, source, kind, chars: body.length, updated: true, public: existing.public === true });
      return;
    }
    const res = addKnowledge(state, { title, text: body, source, kind, public: pubFlag === true, by: String(by ?? "").slice(0, 32), at });
    if (res.ok) {
      added += 1;
      entries.push({ title, source, kind, chars: res.entry.text.length, updated: false, public: res.entry.public === true });
    }
  };

  for (const f of fetched) {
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
  for (const r of results.slice(maxFetch)) store(r, null);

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
    public: publicState,
    at,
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
  r.entries.slice(0, 5).forEach((e, i) => {
    lines.push(`${i + 1}. ${e.updated ? "♻️" : "🆕"} **${inline(e.title, 100)}** (${e.kind === "web" ? "페이지" : "검색 요약"}, ${e.chars}자)\n   ${inline(e.source, 200)}`);
  });
  if (r.entries.length > 5) lines.push(`… 외 ${r.entries.length - 5}개`);
  lines.push("-# 질문할 때 이 자료를 찾아 출처와 함께 답해요. 공개 범위는 `!학습 자료 공개 번호`로 바꿀 수 있어요.");
  return lines.join("\n");
}

const FRESH_RE = /(최신|오늘|어제|지금|현재|실시간|속보|뉴스|시세|가격|환율|주가|날씨|출시|업데이트|버전|순위|일정|결과|근황|트렌드|변동|202[4-9])/;
const QUESTION_RE = /(?:\?|？|(?:뭐|뭔|무슨|왜|어떻게|어디|언제|누가|누구|몇|인가|일까|인지|한가|할까|될까|알려|알고\s*싶|뜻|의미|차이|방법|이유|정리해|설명해))/;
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
      const r = await learn(state, p.query, { recency: p.recency || "", publicFlag: null, maxResults: 3, maxPages: 2, by: "auto" });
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
