// 자율 학습(v1): 내가 말한 것·등록한 관심 주제에서 스스로 학습 후보를 고르고,
// 관련성·내용 길이를 검증해 지식으로 저장한 뒤 활동·상태를 남긴다.
// 페이지 제목을 따라가는 무한 확장은 하지 않고, 한 번에 batchSize개·하루 dailyMax개로 제한한다.
import { hasKnowledgeFor } from "./learning.js";
import { inferRecency, isNoisyAutoTopic, recordLearningActivity, topicBase } from "./web-learning.js";

export const AUTONOMY_DEFAULT_INTERVAL_MIN = 60;
export const AUTONOMY_DEFAULT_BATCH = 2;
export const AUTONOMY_DEFAULT_DAILY_MAX = 10;
export const AUTONOMY_ANGLES = ["최신 동향", "핵심 원리", "활용 사례", "문제점과 해결 방법"];
const KST_OFFSET_MS = 9 * 3600_000;
const MAX_SEARCHED = 300;
const SEARCHED_MAX_AGE_MS = 30 * 86400_000;
const CONVERSATION_MAX_AGE_MS = 7 * 86400_000;
const QUERY_MAX = 80;
// 개인 기억·현재 대화·작업 폴더를 가리키는 말은 검색어로 내보내지 않는다.
const PERSONAL_QUERY_RE = /^(?:내|내가|나의|우리|아까|방금|위에|앞서|이전에|이거|저거|그거|제)(?:\s|$)|(?:^|\s)(?:내|우리|아까|방금|앞서|이전에)\s|(?:한|했던)\s*(?:작업|일)|(?:기억해|기억\s*보여|대화\s*요약|예약\s*(?:목록|추가|삭제)|작업\s*폴더)|(?:오늘|이번|다음|내일|모레)\s*(?:일정|할\s*일|예약|작업)|(?:일정|할\s*일|예약)\s*(?:알려|뭐|보여|있어)|(?:^|\s)(?:이|그|저)\s*(?:코드|파일|프로젝트|저장소|오류|에러|버그|함수|변수|로그|작업|메시지)/;
const SECRET_QUERY_RE = /(?:비밀번호|비밀\s*번호|비번|패스워드|토큰|api\s*키|시크릿|주민등록|전화번호|계좌번호|집\s*주소|이메일|e-?mail)/i;
const TASK_REQUEST_RE = /(?:고쳐|만들|커밋|푸시|설치|실행|삭제|추가|수정|구현|리팩터|테스트|돌려|보여|켜|꺼|예약|기억)(?:해\s*줘|해\s*주세요|해\s*봐|해|하자|할래|줄래|줄\s*수|줘|주세요|봐|까|을래|어때)(?:\s|$|[?.!])/;
const NOISE_QUERY_RE = /https?:\/\/|(?:고쳐|만들|커밋|푸시|리팩터|삭제해|추가해)(?:\s|$)/i;
const FILLER_HEAD_RE = /^(?:혹시|근데|그런데|저기|있잖아|그럼|그래서|음+|아+|어+)\s+/i;
const SOURCE_LABEL = { question: "복습 질문", conversation: "대화 주제", topic: "관심 주제", angle: "자율 탐색" };
const CONVERSATION_QUESTION_RE = /\?|？|(?:뭐|뭔|무슨|왜|어떻게|어디|언제|누가|누구|몇|얼마|인가|일까|인지|한가|할까|될까|알려|설명|뜻|의미|차이|방법|이유|원리|정리해|모르겠|모르는데)/;
const SOURCE_COOLDOWN_MS = {
  question: 6 * 3600_000,
  conversation: 7 * 86400_000,
  angle: 7 * 86400_000,
};

const cleanLine = (v) => String(v ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").replace(/[\s]+/g, " ").trim();
const pad2 = (n) => String(n).padStart(2, "0");

/** KST 기준 날짜 키 (YYYY-MM-DD). 하루 학습 한도를 KST 자정에 초기화한다. */
export function autonomyDayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())}`;
}

export function autonomyKstText(iso) {
  const ms = Date.parse(iso || "");
  if (!Number.isFinite(ms)) return "";
  const k = new Date(ms + KST_OFFSET_MS);
  return `${k.getUTCFullYear()}-${pad2(k.getUTCMonth() + 1)}-${pad2(k.getUTCDate())} ${pad2(k.getUTCHours())}:${pad2(k.getUTCMinutes())}`;
}

/** autonomy.json 상태를 안전한 모양으로 맞춘다(같은 객체를 고쳐 돌려준다). */
export function normalizeAutonomyState(raw) {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  if (typeof s.enabled !== "boolean") s.enabled = !(s.enabled === "false" || s.enabled === 0 || s.enabled === "0");
  if (typeof s.day !== "string") s.day = "";
  const n = Number(s.dayCount);
  s.dayCount = Number.isFinite(n) && n >= 0 ? Math.min(9999, Math.floor(n)) : 0;
  if (typeof s.lastRunAt !== "string") s.lastRunAt = "";
  if (!s.searched || typeof s.searched !== "object" || Array.isArray(s.searched)) s.searched = {};
  if (!s.lastResult || typeof s.lastResult !== "object" || Array.isArray(s.lastResult)) s.lastResult = null;
  return s;
}

function pruneSearched(state, nowMs) {
  const rows = Object.entries(state.searched || {})
    .filter(([, at]) => {
      const t = Date.parse(at || "");
      return Number.isFinite(t) && nowMs - t >= 0 && nowMs - t <= SEARCHED_MAX_AGE_MS;
    })
    .sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]))
    .slice(0, MAX_SEARCHED);
  state.searched = Object.fromEntries(rows);
}

function recentlySearched(state, query, nowMs, cooldownMs) {
  const at = Date.parse(state?.searched?.[String(query).toLowerCase()] || "");
  return Number.isFinite(at) && nowMs - at < cooldownMs;
}

function cleanAutonomyQuery(raw) {
  let base = cleanLine(raw);
  for (let i = 0; i < 3 && FILLER_HEAD_RE.test(base); i++) base = base.replace(FILLER_HEAD_RE, "").trim();
  let q = topicBase(base);
  q = cleanLine(q).replace(/^["'“”‘’]+|["'“”‘’?!.。]+$/g, "").trim();
  if (q.length < 2 || q.length > QUERY_MAX) return "";
  if (!/^[가-힣a-zA-Z0-9]/.test(q)) return "";
  if (PERSONAL_QUERY_RE.test(q) || SECRET_QUERY_RE.test(q) || TASK_REQUEST_RE.test(q) || NOISE_QUERY_RE.test(q)) return "";
  if (isNoisyAutoTopic(q)) return "";
  return q;
}

/**
 * 자율 학습 후보를 우선순위대로 만든다.
 * ① 복습 후보 질문(내가 모른다고 답한 질문) → ② 주기 도래한 직접 관심 주제 →
 * ③ 최근 대화에서 나온 주제 → ④ 직접 관심 주제의 자율 탐색 각도.
 */
export function buildAutonomyCandidates({ learning, autonomy, sessions = {}, now = new Date(), limit = 60, redact = (s) => s } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const nowMs = nowDate.getTime();
  const st = normalizeAutonomyState(autonomy || {});
  const seen = new Set();
  const out = [];
  const maxOut = Math.max(1, Math.min(200, Number(limit) || 60));
  const push = (rawQuery, source, event, extra = {}) => {
    if (out.length >= maxOut) return;
    const query = cleanAutonomyQuery(rawQuery);
    if (!query) return;
    const safe = String(redact(query));
    if (safe !== query) return;
    const key = query.toLowerCase();
    if (seen.has(key)) return;
    const cooldownMs = extra.cooldownMs ?? SOURCE_COOLDOWN_MS[source] ?? 6 * 3600_000;
    if (recentlySearched(st, query, nowMs, cooldownMs)) return;
    seen.add(key);
    out.push({ query, source, event, cooldownMs, ...extra });
  };

  // ① 복습 후보 질문 — 내가 실제로 물어봤지만 답을 못 한 질문
  for (const q of Array.isArray(learning?.questions) ? learning.questions : []) {
    const text = String(q?.text ?? "").trim();
    if (!text) continue;
    push(topicBase(text), "question", "question", { question: q, recency: inferRecency(text) });
  }

  const topics = (Array.isArray(learning?.topics) ? learning.topics : []).filter((t) => t && t.topic && t.auto !== true);
  const dueTopics = topics.filter((t) => {
    const lastMs = Date.parse(t.lastRun || t.at || "");
    const everyMin = Math.max(15, Number(t.everyMin) || 360);
    return !Number.isFinite(lastMs) || lastMs <= 0 || nowMs - lastMs >= everyMin * 60_000;
  });
  // ② 직접 등록한 관심 주제 중 갱신 주기가 된 것
  for (const t of dueTopics) {
    const everyMin = Math.max(15, Number(t.everyMin) || 360);
    push(topicBase(t.topic), "topic", "topic", {
      topicRef: t,
      recency: t.recency || inferRecency(t.topic),
      cooldownMs: everyMin * 60_000,
    });
  }

  // ③ 최근 대화(소유자 로컬 세션)에서 나온 주제 — 이미 아는 주제는 건너뛴다
  for (const s of Object.values(sessions || {})) {
    if (!s || typeof s !== "object" || s.guest) continue;
    const msgs = Array.isArray(s.local?.messages) ? s.local.messages : [];
    const updated = Number(s.local?.updated_at || 0) || 0;
    if (updated && nowMs - updated > CONVERSATION_MAX_AGE_MS) continue;
    for (const m of msgs.slice(-20)) {
      if (!m || m.role !== "user" || typeof m.content !== "string") continue;
      const text = m.content.trim();
      const query = conversationLearningQuery(text, { learning, redact });
      if (!query) continue;
      push(query, "conversation", "web", { recency: inferRecency(text) });
    }
  }

  // ④ 직접 등록한 주제의 자율 탐색 각도 — 페이지 제목 연쇄 확장 대신 고정된 안전한 각도만
  for (const t of dueTopics) {
    const base = cleanAutonomyQuery(topicBase(t.topic));
    if (!base) continue;
    for (const angle of AUTONOMY_ANGLES) {
      push(`${base} ${angle}`, "angle", "topic", { topicRef: t, recency: t.recency || "" });
    }
  }
  return out;
}

/**
 * 자율 학습 한 주기를 실행한다. learn은 보통 learnFromWeb을 감싼 함수이며,
 * requireRelevance·minPageChars·minSnippetChars 같은 품질 옵션을 받는다.
 */
export async function runAutonomyCycle({
  learning,
  autonomy,
  sessions = {},
  now = new Date(),
  batchSize = AUTONOMY_DEFAULT_BATCH,
  dailyMax = AUTONOMY_DEFAULT_DAILY_MAX,
  learn,
  saveLearning = () => {},
  saveAutonomy = () => {},
  log = () => {},
  redact = (s) => s,
  minPageChars = 300,
  minSnippetChars = 60,
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const nowMs = nowDate.getTime();
  const st = normalizeAutonomyState(autonomy || {});
  if (st.enabled === false) return { ran: false, reason: "disabled", processed: [] };
  if (!learning || typeof learning !== "object" || typeof learn !== "function") return { ran: false, reason: "config", processed: [] };

  const day = autonomyDayKey(nowDate);
  if (st.day !== day) {
    st.day = day;
    st.dayCount = 0;
  }
  pruneSearched(st, nowMs);
  const maxDaily = Math.max(1, Math.min(100, Math.floor(Number(dailyMax) || AUTONOMY_DEFAULT_DAILY_MAX)));
  const limit = Math.max(1, Math.min(5, Math.floor(Number(batchSize) || AUTONOMY_DEFAULT_BATCH)));
  let remaining = Math.max(0, maxDaily - st.dayCount);
  const candidates = buildAutonomyCandidates({ learning, autonomy: st, sessions, now: nowDate, redact });
  const picked = candidates.slice(0, limit);
  const processed = [];
  let totalAdded = 0;
  let totalUpdated = 0;

  if (remaining <= 0) {
    st.lastRunAt = nowDate.toISOString();
    st.lastResult = { at: st.lastRunAt, day, picked: 0, added: 0, updated: 0, candidates: candidates.length, processed: [], reason: "daily_limit" };
    try { await saveAutonomy(); } catch (e) { log("warn", `자율 학습 상태를 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`); }
    return { ran: false, reason: "daily_limit", day, dayCount: st.dayCount, dailyMax: maxDaily, added: 0, updated: 0, processed };
  }

  for (const c of picked) {
    if (remaining <= 0) break;
    let r;
    try {
      r = await learn(learning, c.query, {
        recency: c.recency || "",
        publicFlag: null,
        maxResults: Math.min(3, Math.max(1, remaining)),
        maxPages: Math.min(2, Math.max(1, remaining)),
        by: "auto",
        requireRelevance: true,
        minPageChars,
        minSnippetChars,
        maxPerHost: 1,
      });
    } catch (e) {
      r = { ok: false, error: cleanLine(e?.message || e).slice(0, 200) || "알 수 없는 오류" };
    }
    st.searched[c.query.toLowerCase()] = nowDate.toISOString();
    const at = r?.at || nowDate.toISOString();
    if (r && r.ok) {
      const added = Math.max(0, Math.floor(Number(r.added) || 0));
      const updated = Math.max(0, Math.floor(Number(r.updated) || 0));
      totalAdded += added;
      totalUpdated += updated;
      if (added > 0) {
        st.dayCount = Math.min(9999, st.dayCount + added);
        remaining = Math.max(0, remaining - added);
      }
      if (added || updated) {
        recordLearningActivity(learning, {
          at, event: c.event, topic: c.query, added, updated, ok: true,
          note: `자율 학습(${SOURCE_LABEL[c.source] || c.source}) · ${cleanLine(r.provider || "web").slice(0, 40)}`,
        });
      }
      if (c.source === "question" && c.question) {
        const idx = learning.questions.indexOf(c.question);
        if (idx >= 0) learning.questions.splice(idx, 1);
      }
      if (c.topicRef && (c.source === "topic" || c.source === "angle")) {
        c.topicRef.lastRun = nowDate.toISOString();
        c.topicRef.lastCount = added + updated;
        c.topicRef.lastQuery = c.query;
        c.topicRef.lastError = "";
      }
      processed.push({ query: c.query, source: c.source, ok: true, added, updated, provider: r.provider || "" });
      log("info", `자율 학습: "${c.query}" (${SOURCE_LABEL[c.source] || c.source}) · 새로 ${added} · 갱신 ${updated} (${cleanLine(r.provider || "web")})`);
    } else {
      const err = cleanLine(r?.error || "알 수 없는 오류").slice(0, 200);
      if (c.topicRef && (c.source === "topic" || c.source === "angle")) {
        c.topicRef.lastRun = nowDate.toISOString();
        c.topicRef.lastCount = 0;
        c.topicRef.lastQuery = c.query;
        c.topicRef.lastError = err;
      }
      recordLearningActivity(learning, {
        at: nowDate.toISOString(), event: c.event, topic: c.query, added: 0, updated: 0, ok: false,
        note: `자율 학습 실패(${SOURCE_LABEL[c.source] || c.source}): ${err}`,
      });
      processed.push({ query: c.query, source: c.source, ok: false, error: err });
      log("warn", `자율 학습 실패: "${c.query}" (${SOURCE_LABEL[c.source] || c.source}) — ${err}`);
    }
    try {
      await saveLearning();
    } catch (e) {
      log("warn", `자율 학습 지식을 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
    }
  }

  st.lastRunAt = nowDate.toISOString();
  st.lastResult = { at: st.lastRunAt, day, picked: picked.length, added: totalAdded, updated: totalUpdated, candidates: candidates.length, processed };
  try {
    await saveAutonomy();
  } catch (e) {
    log("warn", `자율 학습 상태를 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
  }
  return { ran: true, day, dayCount: st.dayCount, dailyMax: maxDaily, added: totalAdded, updated: totalUpdated, processed, remaining };
}

/**
 * 대화 중 사용자가 물어본 "아직 모르는 지식" 질문에서 안전한 검색어를 뽑는다.
 * 개인정보·비밀값·작업 지시·이미 아는 질문은 제외한다.
 */
export function conversationLearningQuery(text, { learning, redact = (s) => s } = {}) {
  const rawText = String(text ?? "");
  const raw = cleanLine(rawText);
  if (!raw || raw.length < 4 || raw.length > 180) return "";
  if (/^[!/]/.test(raw) || /\n/.test(rawText) || rawText.includes("```")) return "";
  if (/^(?:배워|알아둬|학습|정정)\s*[:：]/.test(raw)) return "";
  if (!CONVERSATION_QUESTION_RE.test(raw)) return "";
  if (PERSONAL_QUERY_RE.test(raw) || SECRET_QUERY_RE.test(raw) || TASK_REQUEST_RE.test(raw) || NOISE_QUERY_RE.test(raw)) return "";
  const query = cleanAutonomyQuery(raw);
  if (!query) return "";
  if (String(redact(query)) !== query) return "";
  if (learning && (hasKnowledgeFor(learning, raw) || hasKnowledgeFor(learning, query))) return "";
  return query;
}

/**
 * 대화 중 모르는 질문을 그 자리에서 품질 검사(관련성·최소 길이)를 거쳐 학습한다.
 * 자율 학습(v1)의 하루 한도에 새로 저장한 지식 수를 합산한다.
 */
export async function learnConversationGap({
  learning,
  autonomy,
  text,
  now = new Date(),
  learn,
  saveLearning = () => {},
  saveAutonomy = () => {},
  log = () => {},
  redact = (s) => s,
  dailyMax = AUTONOMY_DEFAULT_DAILY_MAX,
  minPageChars = 300,
  minSnippetChars = 60,
} = {}) {
  const query = conversationLearningQuery(text, { learning, redact });
  if (!query) return { ran: false, reason: "no_gap" };
  if (!learning || typeof learning !== "object" || typeof learn !== "function") return { ran: false, reason: "config", query };
  const nowDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const st = normalizeAutonomyState(autonomy || {});
  const day = autonomyDayKey(nowDate);
  if (st.day !== day) {
    st.day = day;
    st.dayCount = 0;
  }
  const maxDaily = Math.max(1, Math.min(100, Math.floor(Number(dailyMax) || AUTONOMY_DEFAULT_DAILY_MAX)));
  const remaining = Math.max(0, maxDaily - st.dayCount);
  if (remaining <= 0) return { ran: false, reason: "daily_limit", query };
  let r;
  try {
    r = await learn(learning, query, {
      recency: inferRecency(String(text ?? "")),
      publicFlag: null,
      maxResults: Math.min(2, remaining),
      maxPages: 1,
      by: "auto",
      requireRelevance: true,
      minPageChars,
      minSnippetChars,
      maxPerHost: 1,
    });
  } catch (e) {
    r = { ok: false, error: cleanLine(e?.message || e).slice(0, 200) || "알 수 없는 오류" };
  }
  if (!r || !r.ok) {
    const error = cleanLine(r?.error || "관련 자료 없음").slice(0, 200);
    try {
      await saveLearning();
      await saveAutonomy();
    } catch (e) {
      log("warn", `대화 중 학습 상태를 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
    }
    return { ran: true, ok: false, query, error };
  }
  const added = Math.max(0, Math.floor(Number(r.added) || 0));
  const updated = Math.max(0, Math.floor(Number(r.updated) || 0));
  if (added > 0) st.dayCount = Math.min(9999, st.dayCount + added);
  recordLearningActivity(learning, {
    at: r.at || nowDate.toISOString(), event: "web", topic: query, added, updated, ok: true,
    note: `대화 중 학습 · ${cleanLine(r.provider || "web").slice(0, 40)}`,
  });
  try {
    await saveLearning();
    await saveAutonomy();
  } catch (e) {
    log("warn", `대화 중 학습 상태를 저장하지 못했어요: ${cleanLine(e?.message || e).slice(0, 160)}`);
  }
  return { ran: true, ok: true, query, added, updated, provider: r.provider || "" };
}

/** `!학습 자율` 상태 카드용 글. */
export function autonomyStatusText({ autonomy, intervalMin = AUTONOMY_DEFAULT_INTERVAL_MIN, batch = AUTONOMY_DEFAULT_BATCH, dailyMax = AUTONOMY_DEFAULT_DAILY_MAX, now = new Date() } = {}) {
  const st = normalizeAutonomyState(autonomy || {});
  const today = autonomyDayKey(now);
  const used = st.day === today ? st.dayCount : 0;
  const interval = Math.max(0, Math.floor(Number(intervalMin) || 0));
  const last = st.lastResult;
  const lines = [
    `${st.enabled === false ? "⚪" : "🟢"} **자율 학습(v1)**: ${st.enabled === false ? "꺼짐" : "켜짐"}`,
    `- 실행 간격: ${interval > 0 ? `${interval}분마다` : "예약 꺼짐 (수동 실행만)"} · 한 번에 최대 ${Math.max(1, Math.floor(Number(batch) || AUTONOMY_DEFAULT_BATCH))}개`,
    `- 오늘 학습: ${used}/${Math.max(1, Math.floor(Number(dailyMax) || AUTONOMY_DEFAULT_DAILY_MAX))}개${st.day && st.day !== today ? ` (${st.day} 기준)` : ""}`,
    st.lastRunAt ? `- 최근 실행: ${autonomyKstText(st.lastRunAt)} KST` : "- 최근 실행: 아직 없음",
  ];
  if (last) {
    lines.push(`- 최근 결과: 후보 ${last.candidates ?? 0}개 중 ${last.picked ?? 0}개 시도 · 새로 ${last.added ?? 0} · 갱신 ${last.updated ?? 0}`);
    for (const p of (last.processed || []).slice(-4)) {
      lines.push(`  · ${p.ok ? "✅" : "⚠️"} ${p.query}${p.ok ? ` — 새로 ${p.added} · 갱신 ${p.updated}` : ` — ${p.error || "실패"}`}`);
    }
  }
  lines.push("제어: `!학습 자율 켜기` · `!학습 자율 끄기` · `!학습 자율 지금`");
  return lines.join("\n");
}

/** `!학습 자율 [상태|켜기|끄기|지금]` 명령 처리. */
export async function handleAutonomyCommand(arg, { autonomy, intervalMin, batch, dailyMax, now = new Date(), save = () => true, runNow = null } = {}) {
  const st = normalizeAutonomyState(autonomy || {});
  const action = String(arg ?? "").trim().toLowerCase();
  const persist = () => save() !== false;
  const interval = Math.max(0, Math.floor(Number(intervalMin) || 0));
  const batchN = Math.max(1, Math.floor(Number(batch) || AUTONOMY_DEFAULT_BATCH));
  const dailyN = Math.max(1, Math.floor(Number(dailyMax) || AUTONOMY_DEFAULT_DAILY_MAX));
  if (!action || ["상태", "status", "보기", "show"].includes(action)) {
    return autonomyStatusText({ autonomy: st, intervalMin: interval, batch: batchN, dailyMax: dailyN, now });
  }
  if (["켜기", "켜", "on", "enable", "활성"].includes(action)) {
    if (st.enabled !== true) {
      const prev = st.enabled;
      st.enabled = true;
      if (!persist()) {
        st.enabled = prev;
        return "⚠️ 자율 학습 상태를 저장하지 못했어요. 상태 폴더 권한과 디스크 공간을 확인하세요.";
      }
    }
    return `🟢 자율 학습(v1)을 켰어요. ${interval > 0 ? `${interval}분마다 ` : ""}한 번에 최대 ${batchN}개, 하루 최대 ${dailyN}개를 스스로 찾아 학습합니다.\n${autonomyStatusText({ autonomy: st, intervalMin: interval, batch: batchN, dailyMax: dailyN, now })}`;
  }
  if (["끄기", "꺼", "off", "disable", "중지"].includes(action)) {
    if (st.enabled !== false) {
      const prev = st.enabled;
      st.enabled = false;
      if (!persist()) {
        st.enabled = prev;
        return "⚠️ 자율 학습 상태를 저장하지 못했어요. 상태 폴더 권한과 디스크 공간을 확인하세요.";
      }
    }
    return "⚪ 자율 학습(v1)을 껐어요. 대화 중 실시간 웹 학습과 수동 학습 명령은 그대로 동작합니다.";
  }
  if (["지금", "한번", "run", "now"].includes(action)) {
    if (st.enabled === false) return "⚪ 자율 학습이 꺼져 있어요. 먼저 `!학습 자율 켜기`로 켜 주세요.";
    if (typeof runNow !== "function") return "⚠️ 지금은 자율 학습을 실행할 수 없어요.";
    const res = await runNow();
    if (!res?.ran) {
      const why = res?.reason === "daily_limit" ? "오늘 학습 한도에 도달했어요." : res?.reason === "disabled" ? "자율 학습이 꺼져 있어요." : "실행할 수 있는 후보가 없거나 준비가 안 됐어요.";
      return `🤖 자율 학습: ${why}\n${autonomyStatusText({ autonomy: st, intervalMin, batch, dailyMax, now })}`;
    }
    const lines = [
      `🤖 **자율 학습 실행 결과** — 후보 ${res.processed.length}개 시도 · 새로 ${res.added} · 갱신 ${res.updated}`,
      ...res.processed.map((p) => `${p.ok ? "✅" : "⚠️"} ${p.query} (${SOURCE_LABEL[p.source] || p.source})${p.ok ? ` — 새로 ${p.added} · 갱신 ${p.updated}` : ` — ${p.error || "실패"}`}`),
      `오늘 학습: ${res.dayCount}/${res.dailyMax}개`,
    ];
    return lines.join("\n");
  }
  return "쓰는 법: `!학습 자율` (상태) · `!학습 자율 켜기` · `!학습 자율 끄기` · `!학습 자율 지금`";
}
