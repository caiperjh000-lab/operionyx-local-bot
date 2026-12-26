// 대구 버스·지하철 실시간 정보: 대구광역시 버스정보시스템(BIS)의 공개 HTTPS API(키 없음)만 사용한다.
// 원칙: BIS가 준 값만 그대로 쓰고, 시각을 확인할 수 없거나 오래된 값·빠진 값은 지어내지 않고 표시하지 않는다.
// 지하철은 BIS가 제공하는 역별 도착 예정 정보만 보여 준다 (열차 좌표를 추정하지 않는다).
import { Card, cut } from "./ui.js";

export const TRANSIT_BIS_BASE = "https://businfo.daegu.go.kr:8095/dbms_web_api";
export const TRANSIT_DEFAULT_INTERVAL_HOURS = 3;
export const TRANSIT_SOURCE = "대구광역시 버스정보시스템(BIS)";
export const BUS_POSITION_MAX_AGE_SEC = 15 * 60;
const KST_OFFSET_MS = 9 * 3600_000;
const BUS_POSITION_MAX_FUTURE_SEC = 5 * 60;
const SUBWAY_ARRIVAL_MAX_PAST_SEC = 10 * 60;
const SUBWAY_ARRIVAL_MAX_FUTURE_SEC = 2 * 3600;
const BUS_STOP_LIMIT = 10;
const BUS_ROUTE_BUS_LIMIT = 4;
const BUS_PLAN_OPTION_LIMIT = 3;

const pad2 = (n) => String(n).padStart(2, "0");
function kstDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Date(d.getTime() + KST_OFFSET_MS);
}
/** 한국 시간(KST, UTC+9) 기준 시각 "HH:MM:SS" */
export function kstClock(date = new Date()) {
  const d = kstDate(date);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}
/** 한국 시간(KST) 기준 날짜와 시각 "YYYY-MM-DD HH:MM:SS" */
export function kstDateTime(date = new Date()) {
  const d = kstDate(date);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${kstClock(date)}`;
}
function kstSecondsOfDay(date) {
  const d = kstDate(date);
  return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
}

/** 설정한 시간대 기준으로 intervalHours시간마다 바뀌는 발송 구간 키 (예: 3시간이면 0~2시, 3~5시 …). */
export function transitBucketKey(date = new Date(), intervalHours = TRANSIT_DEFAULT_INTERVAL_HOURS, timeZone = "Asia/Seoul") {
  const interval = Math.max(1, Math.min(24, Math.floor(Number(intervalHours) || TRANSIT_DEFAULT_INTERVAL_HOURS)));
  const d = date instanceof Date ? date : new Date(date);
  const fmt = (tz) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
  let parts;
  try {
    parts = fmt(timeZone);
  } catch {
    parts = fmt("UTC");
  }
  const hour = Number(parts.hour) % 24;
  return `${parts.year}-${parts.month}-${parts.day}:${Math.floor(hour / interval)}`;
}

// null·빈 문자열을 Number()로 바꾸면 0이 되어 없는 값이 0으로 보이므로, 빈 값은 반드시 null로 둔다.
const asNumber = (v) => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const asInt = (v) => {
  const n = asNumber(v);
  return n === null ? null : Math.round(n);
};
const asText = (v, max = 80) => {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  const s = String(v).replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return s ? s.slice(0, max) : null;
};
const normalizeText = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, "");

/** "HHMMSS" 또는 "HH:MM:SS"를 자정부터의 초로 바꾼다. 시각으로 읽을 수 없으면 null. */
export function parseClockSeconds(value) {
  const s = String(value ?? "").trim();
  const m = /^(\d{1,2}):?(\d{2}):?(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  const se = Number(m[3]);
  if (h > 23 || mi > 59 || se > 59) return null;
  return h * 3600 + mi * 60 + se;
}
function formatClockSeconds(sec) {
  const n = ((Math.round(sec) % 86400) + 86400) % 86400;
  return `${pad2(Math.floor(n / 3600))}:${pad2(Math.floor((n % 3600) / 60))}:${pad2(n % 60)}`;
}
/** target - now (초). 자정을 넘어가는 차이는 ±12시간 안쪽으로 맞춘다. */
function clockDiffSeconds(targetSec, nowSec) {
  let d = targetSec - nowSec;
  if (d > 43200) d -= 86400;
  if (d < -43200) d += 86400;
  return d;
}
function nowOf(opts = {}) {
  const v = typeof opts.now === "function" ? opts.now() : opts.now;
  const d = v instanceof Date ? v : new Date(v ?? Date.now());
  return Number.isFinite(d.getTime()) ? d : new Date();
}

async function getJson(url, { fetchImpl = globalThis.fetch, signal, timeoutMs = 15000 } = {}) {
  const ac = new AbortController();
  const onAbort = () => ac.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { Accept: "application/json", "Accept-Language": "ko-KR,ko;q=0.9", "User-Agent": "operionyx-local-bot/1.0" },
      signal: ac.signal,
    });
    if (!res?.ok) throw new Error(`HTTP ${res?.status ?? "?"}`);
    try {
      return await res.json();
    } catch {
      throw new Error("교통 서버 응답을 읽지 못했어요 (JSON 아님)");
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (ac.signal.aborted) throw new Error("교통 서버 응답 시간 초과");
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

function bisUrl(pathname, params) {
  const u = new URL(TRANSIT_BIS_BASE + pathname);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    }
  }
  return u.toString();
}
async function bisGet(pathname, params, opts = {}) {
  const data = await getJson(bisUrl(pathname, params), opts);
  const header = data?.header;
  if (!header || header.success !== true || String(header.resultCode) !== "0000") {
    const msg = asText(header?.resultMsg, 80) || "알 수 없는 오류";
    throw new Error(`교통 정보 조회 실패: ${msg}`);
  }
  return data.body;
}

function matchScore(name, q) {
  if (!q) return 0;
  if (name === q) return 3;
  if (name.startsWith(q)) return 2;
  if (name.includes(q)) return 1;
  return 0;
}

/** 정류소 이름으로 대구 BIS 정류소를 검색한다. 결과는 이름이 검색어와 더 잘 맞는 순서다. */
export async function searchBusStops(query, opts = {}) {
  const q = asText(query, 60);
  if (!q) throw new Error("정류소 검색어가 비어 있습니다.");
  const body = await bisGet("/bs/search", { searchText: q }, opts);
  if (!Array.isArray(body)) throw new Error("정류소 검색 응답 형식이 올바르지 않습니다.");
  const stops = [];
  for (const raw of body) {
    const id = asText(raw?.bsId, 20);
    const name = asText(raw?.bsNm, 80);
    if (!id || !/^\d{6,14}$/.test(id) || !name) continue;
    stops.push({
      id,
      name,
      wincId: asText(raw?.wincId, 20) || "",
      routes: asText(raw?.routeList, 200) || "",
      x: asNumber(raw?.ngisXPos),
      y: asNumber(raw?.ngisYPos),
      substIds: String(raw?.substIds ?? "").split(",").map((s) => s.trim()).filter((s) => /^\d{3}$/.test(s)),
    });
  }
  const qn = normalizeText(q);
  return stops
    .map((stop, index) => ({ stop, index, score: matchScore(normalizeText(stop.name), qn) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ stop }) => stop);
}

/** 버스 노선 번호로 노선을 찾는다 (검색어가 노선 번호와 맞는 것만). */
export async function searchBusRoutes(query, opts = {}) {
  const q = asText(query, 60);
  if (!q) return [];
  const body = await bisGet("/route/search", { searchText: q }, opts);
  if (!Array.isArray(body)) throw new Error("노선 검색 응답 형식이 올바르지 않습니다.");
  const qn = normalizeText(q);
  const items = [];
  for (const raw of body) {
    const routeId = asText(raw?.routeId, 20);
    const routeNo = asText(raw?.routeNo, 30);
    if (!routeId || !/^\d{6,14}$/.test(routeId) || !routeNo) continue;
    const n = normalizeText(routeNo);
    let score = 0;
    if (n === qn) score = 3;
    else if (n.startsWith(qn)) score = 2;
    else if (n.includes(qn)) score = 1;
    if (!score) continue; // routeNote 등에 검색어가 들어간 다른 노선은 버린다
    items.push({ routeId, routeNo, routeTCd: asText(raw?.routeTCd, 4) || "", routeNote: asText(raw?.routeNote, 120) || "", score });
  }
  if (!items.length) return [];
  const exact = items.filter((i) => i.score === 3);
  const prefix = items.filter((i) => i.score === 2);
  const pool = exact.length ? exact : prefix.length ? prefix : items;
  const seen = new Set();
  const out = [];
  for (const item of pool.sort((a, b) => b.score - a.score)) {
    if (seen.has(item.routeId)) continue;
    seen.add(item.routeId);
    out.push({ routeId: item.routeId, routeNo: item.routeNo, routeTCd: item.routeTCd, routeNote: item.routeNote });
    if (out.length >= 5) break;
  }
  return out;
}

const isStopId = (v) => /^\d{6,14}$/.test(String(v ?? ""));
const isRouteId = (v) => /^\d{6,14}$/.test(String(v ?? ""));

/** 정류소 ID의 실시간 버스 도착 정보 (BIS /realtime/arr2). */
export async function fetchBusStopArrivals(bsId, opts = {}) {
  const id = asText(bsId, 20);
  if (!isStopId(id)) throw new Error("정류소 ID가 올바르지 않습니다.");
  const now = nowOf(opts);
  const body = await bisGet(`/realtime/arr2/${id}`, undefined, opts);
  if (!body || typeof body !== "object") throw new Error("버스 도착 응답 형식이 올바르지 않습니다.");
  if (body.block === true) throw new Error(`버스 도착 정보 조회가 막혔습니다: ${asText(body.blockMsg, 80) || "잠시 뒤 다시 시도해 주세요"}`);
  if (!Array.isArray(body.list)) throw new Error("버스 도착 응답 형식이 올바르지 않습니다.");
  const routes = [];
  for (const group of body.list) {
    const routeNo = asText(group?.routeNo, 30);
    if (!routeNo) continue;
    const arrivals = [];
    for (const raw of Array.isArray(group?.arrList) ? group.arrList : []) {
      const arrState = asText(raw?.arrState, 40);
      const lastStop = asText(raw?.bsNm, 80);
      if (!arrState && !lastStop) continue; // 둘 다 없으면 도착 상태를 확인할 수 없으므로 넣지 않는다
      arrivals.push({
        routeNo: asText(raw?.routeNo, 30) || routeNo,
        routeId: asText(raw?.routeId, 20) || "",
        moveDir: asText(raw?.moveDir, 4) || "",
        arrState,
        lastStop,
        bsGap: asInt(raw?.bsGap),
        prevBsGap: asInt(raw?.prevBsGap),
        vehicleId: asText(raw?.vhcNo2, 20) || "",
        lowFloor: raw?.busTCd2 === "D",
      });
    }
    routes.push({ routeNo, arrivals });
  }
  return { stopId: id, routes, fetchedAt: now.toISOString() };
}

/** BIS가 준 도착 상태를 그대로 읽기 좋게 만든다. 값이 없으면 null. */
function arrivalStateText(a) {
  const state = a?.arrState || null;
  const last = a?.lastStop || null;
  if (!state && !last) return null;
  if (state === "기점출발예정" && last && last.includes(state)) return last;
  const special = state === "기점출발예정" || state === "운행종료";
  const gap = !special && a.bsGap !== null && a.bsGap >= 0 ? `${a.bsGap}개소 전` : null;
  let place = null;
  if (last && state !== "운행종료") place = state === "기점출발예정" ? last : `직전 ${last}`;
  const extra = [gap, place].filter(Boolean).join(", ");
  if (state) return extra ? `${state} (${extra})` : state;
  return extra || null;
}
function arrivalText(a) {
  return arrivalStateText(a) || "도착 예정 정보 없음";
}
function routeArrivalsLine(group, maxArrivals = 2) {
  const shown = (group.arrivals || []).slice(0, maxArrivals).map(arrivalText);
  const more = (group.arrivals || []).length > maxArrivals ? ` / 외 ${group.arrivals.length - maxArrivals}대` : "";
  return `${group.routeNo}: ${shown.length ? shown.join(" / ") + more : "도착 예정 정보 없음"}`;
}

/** 노선의 실시간 버스 위치와 노선 정보. 오래되었거나 시각을 확인할 수 없는 위치는 표시 목록에서 뺀다. */
export async function fetchBusRoutePositions(routeId, opts = {}) {
  const id = asText(routeId, 20);
  if (!isRouteId(id)) throw new Error("노선 ID가 올바르지 않습니다.");
  const now = nowOf(opts);
  const [info, rawStops, rawPositions] = await Promise.all([
    bisGet("/route/info", { routeId: id }, opts),
    bisGet("/bs/route", { routeId: id }, opts),
    bisGet("/bs/position", { routeId: id }, opts),
  ]);
  if (!info || typeof info !== "object") throw new Error("노선 정보 응답 형식이 올바르지 않습니다.");
  if (!Array.isArray(rawStops) || !Array.isArray(rawPositions)) throw new Error("노선 위치 응답 형식이 올바르지 않습니다.");

  const stops = [];
  for (const raw of rawStops) {
    const bsId = asText(raw?.bsId, 20);
    const bsNm = asText(raw?.bsNm, 80);
    const moveDir = asText(raw?.moveDir, 4);
    const seq = asNumber(raw?.seq);
    if (!bsId || !bsNm || moveDir === null || seq === null) continue;
    stops.push({ bsId, bsNm, moveDir, seq });
  }
  stops.sort((a, b) => a.moveDir.localeCompare(b.moveDir) || a.seq - b.seq);
  const byDir = new Map();
  for (const s of stops) {
    if (!byDir.has(s.moveDir)) byDir.set(s.moveDir, []);
    byDir.get(s.moveDir).push(s);
  }

  const nowSec = kstSecondsOfDay(now);
  const dirs = new Map();
  let unverifiedCount = 0;
  let staleCount = 0;
  for (const raw of rawPositions) {
    const bsId = asText(raw?.bsId, 20);
    const moveDir = asText(raw?.moveDir, 4);
    const reportSec = parseClockSeconds(raw?.arTime);
    if (!bsId || moveDir === null || reportSec === null) {
      unverifiedCount++;
      continue;
    }
    const age = nowSec - reportSec; // 아래에서 자정 경계를 맞춘다
    const adjusted = age < -43200 ? age + 86400 : age > 43200 ? age - 86400 : age;
    if (adjusted < -BUS_POSITION_MAX_FUTURE_SEC) {
      unverifiedCount++;
      continue;
    }
    if (adjusted > BUS_POSITION_MAX_AGE_SEC) {
      staleCount++;
      continue;
    }
    const list = byDir.get(moveDir) || [];
    const idx = list.findIndex((s) => s.bsId === bsId);
    const cur = idx >= 0 ? list[idx] : null;
    const next = idx >= 0 ? list[idx + 1] || null : null;
    if (!dirs.has(moveDir)) dirs.set(moveDir, []);
    dirs.get(moveDir).push({
      vehicleNo: asText(raw?.vhcNo, 40) || "차량 번호 정보 없음",
      moveDir,
      bsId,
      currentStop: cur ? cur.bsNm : null,
      nextStop: next ? next.bsNm : null,
      currentSeq: cur ? cur.seq : null,
      reportTime: formatClockSeconds(reportSec),
      ageSec: adjusted,
    });
  }
  const directions = [];
  for (const [moveDir, buses] of dirs) {
    const list = byDir.get(moveDir) || [];
    buses.sort((a, b) => (a.currentSeq ?? 1e9) - (b.currentSeq ?? 1e9) || a.vehicleNo.localeCompare(b.vehicleNo));
    directions.push({
      moveDir,
      from: list.length ? list[0].bsNm : null,
      to: list.length ? list[list.length - 1].bsNm : null,
      buses,
    });
  }
  directions.sort((a, b) => a.moveDir.localeCompare(b.moveDir));
  return {
    routeId: id,
    routeNo: asText(info.routeNo, 30) || "노선 정보 없음",
    stNm: asText(info.stNm, 80),
    edNm: asText(info.edNm, 80),
    avgTm: asText(info.avgTm, 80),
    comNm: asText(info.comNm, 120),
    directions,
    totalBuses: rawPositions.length,
    shownBuses: directions.reduce((n, d) => n + d.buses.length, 0),
    staleCount,
    unverifiedCount,
    fetchedAt: now.toISOString(),
  };
}

function looksLikeRouteQuery(q) {
  return /^(?:\d|[가-힣]{1,4}\s*\d)/.test(String(q ?? "").trim());
}

/** 버스 검색: 정류소면 실시간 도착, 노선 번호면 실시간 버스 위치. mode로 둘 중 하나를 강제할 수 있다. */
export async function busLookup(query, { mode = "auto", limitRoutes = 2, ...opts } = {}) {
  const q = asText(query, 60);
  if (!q) throw new Error("검색어를 적어 주세요. 예: `!버스 동대구역`, `!버스 156`");
  const now = nowOf(opts);

  const tryStops = async () => {
    const stops = await searchBusStops(q, opts);
    if (!stops.length) return null;
    const stop = stops[0];
    const report = await fetchBusStopArrivals(stop.id, opts);
    return { kind: "stop", query: q, stop, report, otherStops: stops.slice(1, 4), fetchedAt: now.toISOString() };
  };
  const tryRoutes = async () => {
    const routes = await searchBusRoutes(q, opts);
    if (!routes.length) return null;
    const picked = routes.slice(0, Math.max(1, Math.min(3, limitRoutes)));
    const settled = await Promise.all(
      picked.map((r) =>
        fetchBusRoutePositions(r.routeId, opts).catch((e) => ({
          error: e?.message || String(e),
          routeId: r.routeId,
          routeNo: r.routeNo,
        })),
      ),
    );
    const ok = settled.filter((r) => !r.error);
    if (!ok.length) throw new Error(settled[0]?.error || "노선 위치를 조회하지 못했어요.");
    return { kind: "route", query: q, routes: ok, failed: settled.filter((r) => r.error), fetchedAt: now.toISOString() };
  };

  if (mode === "stop") return (await tryStops()) || { kind: "none", query: q };
  if (mode === "route") return (await tryRoutes()) || { kind: "none", query: q };
  const order = looksLikeRouteQuery(q) ? [tryRoutes, tryStops] : [tryStops, tryRoutes];
  for (const step of order) {
    const result = await step();
    if (result) return result;
  }
  return { kind: "none", query: q };
}

/** "출발 -> 도착" 꼴의 검색어를 나눈다. 화살표(->, →, =>, >), "출발 X 도착 Y", "X에서 Y까지"를 알아본다. */
export function parseTripArgs(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const clean = (s) => s.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "").trim();
  const patterns = [
    /^(.+?)\s*(?:->|→|=>|＞|>)\s*(.+)$/,
    /^출발\s*[:：]?\s*(.+?)\s+도착\s*[:：]?\s*(.+)$/,
    /^(.+?)\s*에서\s+(.+?)\s*(?:까지)?$/,
  ];
  for (const re of patterns) {
    const m = re.exec(raw);
    if (!m) continue;
    const from = clean(m[1]);
    const to = clean(m[2]).replace(/\s*까지$/, "").trim();
    if (from && to) return { from, to };
  }
  return null;
}

/** 버스 출발→도착 경로와 각 승차 정류소의 실시간 도착 정보. */
export async function planBusTrip(origin, destination, opts = {}) {
  const fromQ = asText(origin, 60);
  const toQ = asText(destination, 60);
  if (!fromQ || !toQ) throw new Error("출발지와 도착지를 모두 적어 주세요. 예: `!버스 동대구역 -> 반월당역`");
  const now = nowOf(opts);
  const [fromStops, toStops] = await Promise.all([searchBusStops(fromQ, opts), searchBusStops(toQ, opts)]);
  if (!fromStops.length) throw new Error(`출발 정류소를 찾지 못했어요: ${fromQ}`);
  if (!toStops.length) throw new Error(`도착 정류소를 찾지 못했어요: ${toQ}`);
  const originStop = fromStops[0];
  const destinationStop = toStops[0];
  if (originStop.id === destinationStop.id) throw new Error("출발 정류소와 도착 정류소가 같습니다.");
  if (originStop.x === null || originStop.y === null || destinationStop.x === null || destinationStop.y === null) {
    throw new Error("정류소 좌표를 확인할 수 없어 경로를 찾지 못했어요.");
  }
  const body = await bisGet(
    "/srcdstroute",
    {
      srcXPos: originStop.x,
      srcYPos: originStop.y,
      dstXPos: destinationStop.x,
      dstYPos: destinationStop.y,
      srcBsID: originStop.id,
      dstBsID: destinationStop.id,
    },
    opts,
  );
  if (!Array.isArray(body)) throw new Error("경로 검색 응답 형식이 올바르지 않습니다.");

  const liveCache = new Map();
  const getLive = async (stopId, routeNo) => {
    let pending = liveCache.get(stopId);
    if (!pending) {
      pending = fetchBusStopArrivals(stopId, opts)
        .then((report) => ({ ok: true, report }))
        .catch((e) => ({ ok: false, error: e?.message || String(e) }));
      liveCache.set(stopId, pending);
    }
    const result = await pending;
    if (!result.ok) return { ok: false, error: result.error, arrivals: [] };
    const group = result.report.routes.find((g) => g.routeNo === routeNo);
    return { ok: true, arrivals: group ? group.arrivals.slice(0, 2) : [] };
  };

  const options = [];
  for (const raw of body.slice(0, BUS_PLAN_OPTION_LIMIT)) {
    const legs = [];
    for (const leg of (Array.isArray(raw?.list) ? raw.list : []).slice(0, 4)) {
      const routeNo = asText(leg?.routeNo, 30);
      const stBsId = asText(leg?.stBsId, 20);
      if (!routeNo) continue;
      const live = isStopId(stBsId) ? await getLive(stBsId, routeNo) : { ok: false, error: "출발 정류소 ID가 없습니다", arrivals: [] };
      legs.push({
        routeId: asText(leg?.routeId, 20) || "",
        routeNo,
        routeType: asText(leg?.routeType, 20) || "",
        routeNote: asText(leg?.routeNote, 80) || "",
        stBsId: stBsId || "",
        stBsNm: asText(leg?.stBsNm, 80) || "출발 정류소 정보 없음",
        edBsNm: asText(leg?.edBsNm, 80) || "도착 정류소 정보 없음",
        edBsId: asText(leg?.edBsId, 20) || "",
        time: asText(leg?.time, 20),
        gap: asText(leg?.gap, 20),
        dist: asText(leg?.dist, 20),
        live,
      });
    }
    options.push({
      totalTime: asText(raw?.totalTime, 20),
      totalDist: asText(raw?.totalDist, 20),
      trans: asText(raw?.trans, 20),
      transCd: asText(raw?.transCd, 4),
      legs,
    });
  }
  return { status: "ok", originStop, destinationStop, options, fetchedAt: now.toISOString() };
}

// ── 대구 도시철도 역 목록 ──────────────────────────────
// 역 코드/순서: 대구 도시철도 공식 역 번호(1호선 115~149, 2호선 216~244, 3호선 312~341).
// 이름은 현재 역명, apiName은 BIS 응답에서 쓰는 표기(다를 때만), aliases는 검색용 옛 이름·부역명.
function rawStation(id, name, aliases = [], apiName = null) {
  return { id, name, aliases, apiName };
}
const RAW_LINES = [
  [1, [
    rawStation("115", "설화명곡"), rawStation("116", "화원"), rawStation("117", "대곡", ["대곡(정부대구청사)"]),
    rawStation("118", "진천", ["진천(보강병원)"]), rawStation("119", "월배"), rawStation("120", "상인", ["상인(대구보훈병원)"]),
    rawStation("121", "월촌"), rawStation("122", "송현", ["송현(참조은병원)"]),
    rawStation("123", "서부정류장", ["성당못", "서부정류장(관문시장)", "관문시장"], "서부정류장"),
    rawStation("124", "대명"), rawStation("125", "안지랑", ["안지랑(대구가톨릭대학교병원)"]), rawStation("126", "현충로"),
    rawStation("127", "영대병원", ["영대병원(남구청)", "영대병원(영남이공대학교)"]), rawStation("128", "교대"),
    rawStation("129", "명덕", ["명덕(2·28민주운동기념회관)"]), rawStation("130", "반월당", ["반월당(봉산문화회관)", "반월당(메트로센터)"]),
    rawStation("131", "중앙로", ["중앙로(시청)", "중구청"]), rawStation("132", "대구역"),
    rawStation("133", "칠성시장", ["칠성"], "칠성"), rawStation("134", "신천", ["신천(경북대입구)"]), rawStation("135", "동대구역"),
    rawStation("136", "동구청(큰고개)", ["동구청", "큰고개"], "큰고개"),
    rawStation("137", "아양교", ["대구국제공항입구", "아양교(대구국제공항입구)"]), rawStation("138", "동촌", ["동촌(동촌유원지)", "동촌유원지"]),
    rawStation("139", "해안"), rawStation("140", "방촌"), rawStation("141", "용계"), rawStation("142", "율하"), rawStation("143", "신기"),
    rawStation("144", "반야월"), rawStation("145", "각산"), rawStation("146", "안심"), rawStation("147", "대구한의대병원"),
    rawStation("148", "부호", ["부호(경일대·호산대)"]), rawStation("149", "하양", ["하양(대구가톨릭대)"]),
  ]],
  [2, [
    rawStation("216", "문양"), rawStation("217", "다사"), rawStation("218", "대실"), rawStation("219", "강창"), rawStation("220", "계명대"),
    rawStation("221", "성서산업단지", ["성서공단"], "성서공단"), rawStation("222", "이곡"), rawStation("223", "용산"), rawStation("224", "죽전"),
    rawStation("225", "감삼"), rawStation("226", "두류"), rawStation("227", "내당"), rawStation("228", "반고개"),
    rawStation("229", "청라언덕", ["서문시장"], "서문시장"), rawStation("230", "반월당"), rawStation("231", "경대병원"),
    rawStation("232", "대구은행"), rawStation("233", "범어"), rawStation("234", "수성구청"), rawStation("235", "만촌"),
    rawStation("236", "담티", ["담티(수성대·대륜)", "담티(산대.대륜)", "수성대"], "담티(산대.대륜)"), rawStation("237", "연호"),
    rawStation("238", "수성알파시티", ["대공원"], "대공원"), rawStation("239", "고산"), rawStation("240", "신매"), rawStation("241", "사월"),
    rawStation("242", "정평"), rawStation("243", "임당"), rawStation("244", "영남대"),
  ]],
  [3, [
    rawStation("312", "칠곡경대병원"), rawStation("313", "학정"), rawStation("314", "팔거"), rawStation("315", "동천"), rawStation("316", "칠곡운암"),
    rawStation("317", "구암", ["구암(과학대,보건대입구)", "과학대", "보건대입구"], "구암(과학대,보건대입구)"), rawStation("318", "태전"),
    rawStation("319", "매천"), rawStation("320", "매천시장"), rawStation("321", "팔달"), rawStation("322", "공단"), rawStation("323", "만평"),
    rawStation("324", "팔달시장"), rawStation("325", "원대"), rawStation("326", "북구청"), rawStation("327", "달성공원"),
    rawStation("328", "서문시장"), rawStation("329", "신남"),
    rawStation("330", "남산", ["남산(계명네거리)", "계명네거리"], "남산(계명네거리)"), rawStation("331", "명덕"), rawStation("332", "건들바위"),
    rawStation("333", "대봉교"), rawStation("334", "수성시장"), rawStation("335", "수성구민운동장"), rawStation("336", "어린이회관"),
    rawStation("337", "황금"), rawStation("338", "수성못", ["수성못(TBC)", "TBC"], "수성못(TBC)"), rawStation("339", "지산"),
    rawStation("340", "범물"), rawStation("341", "용지"),
  ]],
];
export const SUBWAY_LINES = {};
export const SUBWAY_STATIONS = [];
for (const [line, list] of RAW_LINES) {
  SUBWAY_LINES[line] = list.map((s, index) => {
    const aliases = new Set(s.aliases);
    const base = (v) => (v && v.includes("(") ? v.slice(0, v.indexOf("(")).trim() : null);
    const b1 = base(s.name);
    const b2 = base(s.apiName);
    if (b1 && b1 !== s.name) aliases.add(b1);
    if (b2 && b2 !== s.name && b2 !== s.apiName) aliases.add(b2);
    const entry = { id: s.id, line, index, name: s.name, apiName: s.apiName, aliases: [...aliases] };
    SUBWAY_STATIONS.push(entry);
    return entry;
  });
}

function normalizeStationKey(s) {
  let t = String(s ?? "").toLowerCase().replace(/\s+/g, "");
  if (t.length > 1 && t.endsWith("역")) t = t.slice(0, -1);
  return t;
}
function splitLinePrefix(query) {
  const raw = String(query ?? "").trim();
  const m = /^(?:([1-3])\s*호선|line\s*([1-3]))\s*(.*)$/i.exec(raw);
  if (!m) return { line: null, text: raw };
  const rest = m[3].trim();
  return { line: Number(m[1] || m[2]), text: rest || raw };
}
function scoreStationEntry(entry, qn) {
  let best = 0;
  const consider = (cand, exactScore) => {
    const n = normalizeStationKey(cand);
    if (!n || !qn) return;
    let s = 0;
    if (n === qn) s = exactScore;
    else if (n.startsWith(qn)) s = exactScore >= 5 ? 3 : 2;
    else if (n.includes(qn)) s = 1;
    if (s > best) best = s;
  };
  consider(entry.name, 5);
  if (entry.apiName) consider(entry.apiName, 4);
  for (const a of entry.aliases) consider(a, 4);
  return best;
}

/** 역 이름으로 대구 도시철도 역을 검색한다. "2호선 서문시장"처럼 호선을 붙일 수 있다. */
export function findSubwayStations(query) {
  const raw = asText(query, 60);
  if (!raw) return { query: "", line: null, matches: [] };
  const { line, text } = splitLinePrefix(raw);
  const qn = normalizeStationKey(text);
  const matches = [];
  for (const entry of SUBWAY_STATIONS) {
    if (line && entry.line !== line) continue;
    const score = scoreStationEntry(entry, qn);
    if (score > 0) matches.push({ entry, score });
  }
  matches.sort((a, b) => b.score - a.score || a.entry.line - b.entry.line || a.entry.index - b.entry.index);
  return { query: raw, line, matches };
}

/** 역 이름을 하나의 역(여러 호선 승강장 포함)으로 확정한다. 여러 역이 맞으면 ambiguous. */
export function resolveSubwayStation(query) {
  const { query: raw, line, matches } = findSubwayStations(query);
  if (!raw) return { status: "none", query: "" };
  if (!matches.length) return { status: "none", query: raw };
  const top = matches[0].score;
  const best = matches.filter((m) => m.score === top).map((m) => m.entry);
  const groups = new Map();
  for (const entry of best) {
    if (!groups.has(entry.name)) groups.set(entry.name, { name: entry.name, entries: [] });
    groups.get(entry.name).entries.push(entry);
  }
  if (groups.size === 1) {
    const station = [...groups.values()][0];
    station.entries.sort((a, b) => a.line - b.line);
    return { status: "ok", station, line, matches };
  }
  const candidates = [...groups.values()].map((g) => {
    g.entries.sort((a, b) => a.line - b.line);
    return { name: g.name, entries: g.entries, label: g.entries.map((e) => `${e.line}호선 ${g.name}`).join(" / ") };
  });
  return { status: "ambiguous", query: raw, line, candidates, matches };
}

/** 역 ID 목록의 실시간 지하철 도착 예정 정보 (BIS /getSubwayArrInfo). 시각을 확인할 수 없거나 오래된 줄은 뺀다. */
export async function fetchSubwayArrivals(substIds, opts = {}) {
  const list = Array.isArray(substIds) ? substIds : String(substIds ?? "").split(",");
  const ids = [...new Set(list.map((v) => String(v ?? "").trim()).filter((v) => /^\d{3}$/.test(v)))];
  if (!ids.length) throw new Error("역 ID가 올바르지 않습니다.");
  const now = nowOf(opts);
  const nowSec = kstSecondsOfDay(now);
  const body = await bisGet("/getSubwayArrInfo", { substIdList: ids.join(",") }, opts);
  if (!Array.isArray(body)) throw new Error("지하철 도착 응답 형식이 올바르지 않습니다.");
  const rows = [];
  let rejected = 0;
  let stale = 0;
  for (const raw of body) {
    const line = asInt(raw?.subRouteId);
    const direction = asText(raw?.routeNote, 40);
    const arMin = asInt(raw?.arTime);
    const atSec = parseClockSeconds(raw?.atTm);
    if (line === null || line < 1 || line > 3 || !direction || arMin === null || arMin < 0 || arMin > 180 || atSec === null) {
      rejected++;
      continue;
    }
    const diff = clockDiffSeconds(atSec, nowSec); // 예정 시각 - 지금
    if (diff < -SUBWAY_ARRIVAL_MAX_PAST_SEC || diff > SUBWAY_ARRIVAL_MAX_FUTURE_SEC) {
      stale++;
      continue;
    }
    rows.push({ line, direction, arMin, arrivalClock: formatClockSeconds(atSec), apiStationName: asText(raw?.substNm, 60) });
  }
  rows.sort((a, b) => a.line - b.line || a.direction.localeCompare(b.direction, "ko") || a.arMin - b.arMin);
  return { rows, rejected, stale, fetchedAt: now.toISOString() };
}

/** 역 하나의 실시간 도착 정보. */
export async function subwayStationReport(query, opts = {}) {
  const resolved = resolveSubwayStation(query);
  if (resolved.status === "none") return { status: "none", query: resolved.query || String(query ?? "") };
  if (resolved.status === "ambiguous") {
    return { status: "ambiguous", query: resolved.query, candidates: resolved.candidates.map((c) => c.label) };
  }
  const station = resolved.station;
  const ids = station.entries.map((e) => e.id);
  const arrivals = await fetchSubwayArrivals(ids, opts);
  const now = nowOf(opts);
  return { status: "ok", station, ids, arrivals, fetchedAt: now.toISOString() };
}

// 같은 환승역의 호선별 역 (2호선 청라언덕 ↔ 3호선 서문시장은 역 이름이 다르다)
const TRANSFER_PAIRS = {
  "1-2": [{ line: 1, name: "반월당" }, { line: 2, name: "반월당" }],
  "1-3": [{ line: 1, name: "명덕" }, { line: 3, name: "명덕" }],
  "2-3": [{ line: 2, name: "청라언덕" }, { line: 3, name: "서문시장" }],
};
function lineEntryByName(line, name) {
  return SUBWAY_LINES[line].find((e) => e.name === name) || null;
}
function buildSubwayLeg(from, to) {
  const line = SUBWAY_LINES[from.line];
  const dirSign = Math.sign(to.index - from.index);
  const terminal = dirSign > 0 ? line[line.length - 1] : line[0];
  const path = [];
  if (dirSign > 0) for (let i = from.index; i <= to.index; i++) path.push(line[i].name);
  else for (let i = from.index; i >= to.index; i--) path.push(line[i].name);
  return {
    line: from.line,
    from: { id: from.id, name: from.name, index: from.index },
    to: { id: to.id, name: to.name, index: to.index },
    direction: terminal.name,
    stopCount: Math.abs(to.index - from.index),
    path,
  };
}
function subwayCandidatePaths(originStation, destinationStation) {
  const result = [];
  for (const o of originStation.entries) {
    for (const d of destinationStation.entries) {
      if (o.id === d.id) continue;
      let legs = [];
      if (o.line === d.line) {
        legs = [buildSubwayLeg(o, d)];
      } else {
        const pair = TRANSFER_PAIRS[[o.line, d.line].sort((a, b) => a - b).join("-")];
        if (!pair) continue;
        const a = lineEntryByName(pair[0].line, pair[0].name);
        const b = lineEntryByName(pair[1].line, pair[1].name);
        if (!a || !b) continue;
        const t1 = o.line === a.line ? a : b; // 출발 호선 쪽 환승역
        const t2 = o.line === a.line ? b : a; // 도착 호선 쪽 환승역
        if (t2.line !== d.line) continue;
        if (o.id !== t1.id) legs.push(buildSubwayLeg(o, t1));
        if (t2.id !== d.id) legs.push(buildSubwayLeg(t2, d));
      }
      if (!legs.length) continue;
      result.push({
        legs,
        transfers: Math.max(0, legs.length - 1),
        totalStops: legs.reduce((n, l) => n + l.stopCount, 0),
      });
    }
  }
  result.sort((a, b) => a.transfers - b.transfers || a.totalStops - b.totalStops || a.legs[0].line - b.legs[0].line);
  return result;
}
function stationErrorText(resolved, role) {
  if (resolved.status === "none") return `${role}을 찾지 못했어요: ${resolved.query}`;
  if (resolved.status === "ambiguous") {
    return `${role}이 여러 개예요: ${resolved.candidates.map((c) => c.label).join(" / ")} — 호선을 붙여 주세요 (예: "3호선 서문시장")`;
  }
  return null;
}
/** 출발역이 도착 방향의 종착역(또는 그 너머)을 향하는 열차인지 확인한다. 확인할 수 없으면 false. */
function directionAllowed(lineEntries, routeNote, leg) {
  const qn = normalizeStationKey(routeNote);
  if (!qn) return false;
  const terminals = lineEntries.filter((e) =>
    [e.name, e.apiName, ...e.aliases].some((c) => c && normalizeStationKey(c) === qn),
  );
  if (!terminals.length) return false;
  const dirSign = Math.sign(leg.to.index - leg.from.index);
  return terminals.some((term) => (dirSign > 0 ? term.index >= leg.to.index : term.index <= leg.to.index));
}

/** 지하철 출발역→도착역 경로. 같은 호선이면 직행, 다르면 한 번 환승(대구 3개 호선은 서로 모두 환승역이 있다). */
export async function planSubwayTrip(origin, destination, opts = {}) {
  const fromRaw = asText(origin, 60);
  const toRaw = asText(destination, 60);
  if (!fromRaw || !toRaw) throw new Error("출발역과 도착역을 모두 적어 주세요. 예: `!지하철 동대구역 -> 반월당역`");
  const oRes = resolveSubwayStation(fromRaw);
  if (oRes.status !== "ok") throw new Error(stationErrorText(oRes, "출발역"));
  const dRes = resolveSubwayStation(toRaw);
  if (dRes.status !== "ok") throw new Error(stationErrorText(dRes, "도착역"));
  const originStation = oRes.station;
  const destinationStation = dRes.station;
  if (originStation.name === destinationStation.name) throw new Error("출발역과 도착역이 같습니다.");
  const paths = subwayCandidatePaths(originStation, destinationStation);
  if (!paths.length) throw new Error("지하철 경로를 찾지 못했어요.");
  const best = paths[0];
  const now = nowOf(opts);
  const legs = [];
  for (const leg of best.legs) {
    const lineEntries = SUBWAY_LINES[leg.line];
    try {
      const arrivals = await fetchSubwayArrivals([leg.from.id], opts);
      const rows = arrivals.rows.filter((r) => r.line === leg.line && directionAllowed(lineEntries, r.direction, leg)).slice(0, 2);
      legs.push({ ...leg, live: { ok: true, rows } });
    } catch (e) {
      legs.push({ ...leg, live: { ok: false, rows: [], error: e?.message || String(e) } });
    }
  }
  return { status: "ok", origin: originStation, destination: destinationStation, legs, fetchedAt: now.toISOString() };
}

// ── 설정 값 읽기 ─────────────────────────────────────
/** TRANSIT_BUS_STOPS: "표시이름=정류소ID, ..." (이름은 생략 가능). */
export function parseBusStopConfig(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return [];
  const entries = raw.split(",").map((x) => x.trim()).filter(Boolean);
  if (entries.length > 5) throw new Error("TRANSIT_BUS_STOPS는 5개 이하로 적으세요.");
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    let label = eq > 0 ? entry.slice(0, eq).trim() : "";
    const id = eq > 0 ? entry.slice(eq + 1).trim() : entry;
    if (eq === 0 || !isStopId(id)) throw new Error(`TRANSIT_BUS_STOPS 형식이 올바르지 않습니다: ${entry.slice(0, 40)} (예: 동대구역=7011006700)`);
    if (!label) label = `정류소 ${id}`;
    if (label.length > 40 || /[\x00-\x1f\x7f]/.test(label)) throw new Error("TRANSIT_BUS_STOPS의 표시 이름은 제어 문자 없는 40자 이하여야 합니다.");
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ label, id });
  }
  return out;
}

/** TRANSIT_SUBWAY_STATIONS: "표시이름=역ID(+역ID), ..." (이름은 생략 가능, 한 항목에 여러 호선 ID는 +로). */
export function parseSubwayStationConfig(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return [];
  const entries = raw.split(",").map((x) => x.trim()).filter(Boolean);
  if (entries.length > 5) throw new Error("TRANSIT_SUBWAY_STATIONS는 5개 이하로 적으세요.");
  const out = [];
  const seen = new Set();
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    let label = eq > 0 ? entry.slice(0, eq).trim() : "";
    const idText = eq > 0 ? entry.slice(eq + 1).trim() : entry;
    if (eq === 0 || !idText) throw new Error(`TRANSIT_SUBWAY_STATIONS 형식이 올바르지 않습니다: ${entry.slice(0, 40)} (예: 동대구역=135)`);
    const ids = idText.split(/[+/]/).map((x) => x.trim()).filter(Boolean);
    if (!ids.length || ids.some((id) => !/^\d{3}$/.test(id))) throw new Error(`TRANSIT_SUBWAY_STATIONS의 역 ID가 올바르지 않습니다: ${idText.slice(0, 20)}`);
    if (ids.length > 4) throw new Error("TRANSIT_SUBWAY_STATIONS 한 항목에는 역 ID를 4개까지 적을 수 있습니다.");
    if (!label) {
      const names = [...new Set(ids.map((id) => SUBWAY_STATIONS.find((e) => e.id === id)?.name).filter(Boolean))];
      const known = ids.every((id) => SUBWAY_STATIONS.some((e) => e.id === id));
      label = known && names.length ? names.join(" / ") : `지하철 ${ids.join("+")}`;
    }
    if (label.length > 40 || /[\x00-\x1f\x7f]/.test(label)) throw new Error("TRANSIT_SUBWAY_STATIONS의 표시 이름은 제어 문자 없는 40자 이하여야 합니다.");
    const key = ids.join("+");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, ids });
  }
  return out;
}

/** 주기적으로 보낼 교통 보고서(정류소별 버스 도착 + 역별 지하철 도착). 한 곳이 실패해도 나머지는 그대로 돌려준다. */
export async function fetchTransitReport({ busStops = [], subwayStations = [] } = {}, opts = {}) {
  const now = nowOf(opts);
  const busResults = await Promise.all(
    busStops.map(async (s) => {
      try {
        return { ...s, ok: true, report: await fetchBusStopArrivals(s.id, opts) };
      } catch (e) {
        return { ...s, ok: false, error: e?.message || String(e) };
      }
    }),
  );
  const subwayResults = await Promise.all(
    subwayStations.map(async (s) => {
      try {
        return { ...s, ok: true, report: await fetchSubwayArrivals(s.ids, opts) };
      } catch (e) {
        return { ...s, ok: false, error: e?.message || String(e) };
      }
    }),
  );
  return { fetchedAt: now.toISOString(), busStops: busResults, subwayStations: subwayResults };
}

// ── 카드 ──────────────────────────────────────────────
const stationTitle = (name) => {
  const s = String(name ?? "");
  if (!s) return "역";
  if (s.endsWith("역") || s.includes("(")) return s;
  return `${s}역`;
};
const sourceFooter = (fetchedAt, extra = "") =>
  `출처: ${TRANSIT_SOURCE} · 조회 시각 ${kstDateTime(new Date(fetchedAt))} KST${extra ? ` · ${extra}` : ""}`;

function subwayArrivalText(row) {
  const eta = row.arMin === 0 ? "도착" : `${row.arMin}분 후 도착 예정`;
  return `${row.line}호선 ${row.direction} 방면 · ${eta}`;
}
function formatPath(path) {
  const names = path.map(stationTitle);
  if (names.length <= 8) return names.join(" → ");
  return [...names.slice(0, 3), "…", ...names.slice(-3)].join(" → ");
}

/** 정류소 실시간 버스 도착 카드 */
export function busStopCard(data) {
  const routes = Array.isArray(data?.report?.routes) ? data.report.routes : [];
  const fetchedAt = data?.report?.fetchedAt || data?.fetchedAt || new Date().toISOString();
  const lines = routes.slice(0, BUS_STOP_LIMIT).map((g) => routeArrivalsLine(g));
  if (routes.length > BUS_STOP_LIMIT) lines.push(`… 외 ${routes.length - BUS_STOP_LIMIT}개 노선`);
  const fields = [{ name: "🚌 실시간 도착", value: lines.length ? lines.join("\n") : "도착 예정 정보 없음" }];
  if (Array.isArray(data?.otherStops) && data.otherStops.length) {
    fields.push({ name: "🔎 다른 정류소", value: data.otherStops.slice(0, 3).map((s) => `${s.name} (${s.id})`).join(" · ") });
  }
  return new Card({
    title: `🚏 ${data.stop.name}`,
    tone: routes.some((g) => g.arrivals.length) ? "ok" : "info",
    body: `정류소 ID ${data.stop.id} · ${routes.length || 0}개 노선`,
    fields,
    footer: sourceFooter(fetchedAt, "BIS가 준 도착 상태(전·전전·N분)를 그대로 표시"),
  });
}

/** 버스 노선 실시간 위치 카드 */
export function busRouteCard(data) {
  const routes = Array.isArray(data?.routes) ? data.routes : [];
  const fetchedAt = data?.fetchedAt || routes[0]?.fetchedAt || new Date().toISOString();
  const fields = [];
  for (const r of routes.slice(0, 3)) {
    const lines = [];
    if (r.avgTm) lines.push(`배차: ${r.avgTm}`);
    let shown = 0;
    for (const d of r.directions || []) {
      const dirLabel = d.from && d.to ? `${d.from} → ${d.to}` : `방향 ${d.moveDir}`;
      lines.push(`[${dirLabel}]`);
      for (const b of d.buses.slice(0, BUS_ROUTE_BUS_LIMIT)) {
        const cur = b.currentStop ? `직전 ${b.currentStop}` : "직전 정류소 확인 불가";
        const next = b.nextStop ? ` · 다음(노선 순서) ${b.nextStop}` : "";
        lines.push(`${b.vehicleNo} · ${cur}${next} · 시각 ${b.reportTime}`);
        shown++;
      }
      if (d.buses.length > BUS_ROUTE_BUS_LIMIT) lines.push(`… 이 방향 ${d.buses.length - BUS_ROUTE_BUS_LIMIT}대 더`);
    }
    if (!shown) lines.push("운행 중인 버스 위치 정보 없음");
    if (r.staleCount || r.unverifiedCount) {
      lines.push(`※ 오래되었거나 시각을 확인할 수 없는 위치 ${r.staleCount + r.unverifiedCount}대는 표시하지 않음`);
    }
    fields.push({ name: `🚌 ${r.routeNo}번${shown ? "" : " · 위치 정보 없음"}`, value: lines.join("\n") });
  }
  for (const f of data?.failed || []) {
    fields.push({ name: `⚠️ ${f.routeNo || "노선"}`, value: `조회 실패: ${cut(String(f.error ?? "알 수 없는 오류"), 120)}` });
  }
  return new Card({
    title: routes.length === 1 ? `🚌 ${routes[0].routeNo}번 실시간 버스 위치` : "🚌 버스 실시간 위치",
    tone: routes.some((r) => r.shownBuses > 0) ? "ok" : "info",
    body: "BIS 노선별 실시간 버스 위치 (마지막 통과 정류소 기준)",
    fields,
    footer: sourceFooter(
      fetchedAt,
      `위치 시각이 ${Math.round(BUS_POSITION_MAX_AGE_SEC / 60)}분을 넘거나 확인할 수 없는 버스는 표시하지 않음`,
    ),
  });
}

/** 버스 출발→도착 경로 카드 */
export function busTripCard(report) {
  const fields = [];
  const options = Array.isArray(report?.options) ? report.options : [];
  if (!options.length) {
    fields.push({ name: "경로 없음", value: "BIS가 이 출발지와 도착지 사이의 버스 경로를 찾지 못했어요." });
  }
  options.forEach((opt, i) => {
    const head = [
      opt.totalTime ? `소요 ${opt.totalTime}` : "소요 시간 정보 없음",
      opt.totalDist || null,
      opt.trans || (opt.legs.length > 1 ? "환승" : null),
    ]
      .filter(Boolean)
      .join(" · ");
    const lines = [];
    opt.legs.forEach((leg, idx) => {
      if (idx > 0) lines.push("↳ 환승");
      const details = [leg.time ? `약 ${leg.time}` : null, leg.gap || null, leg.dist || null].filter(Boolean).join(", ");
      lines.push(`${leg.routeNo}${leg.routeNote ? ` ${leg.routeNote}` : ""}: ${leg.stBsNm} → ${leg.edBsNm}${details ? ` (${details})` : ""}`);
      if (leg.live?.ok) {
        const arrivals = leg.live.arrivals || [];
        lines.push(arrivals.length ? `실시간 ${leg.routeNo}: ${arrivals.map(arrivalText).join(" / ")}` : `실시간 ${leg.routeNo}: 도착 예정 정보 없음`);
      } else {
        lines.push(`실시간 ${leg.routeNo}: 조회 실패`);
      }
    });
    if (!opt.legs.length) lines.push("경로 상세 정보 없음");
    fields.push({ name: `경로 ${i + 1} · ${head}`, value: lines.join("\n") });
  });
  return new Card({
    title: `🚌 ${report.originStop.name} → ${report.destinationStop.name}`,
    tone: options.length ? "ok" : "info",
    body: `출발 ${report.originStop.name} (${report.originStop.id}) · 도착 ${report.destinationStop.name} (${report.destinationStop.id})`,
    fields,
    footer: sourceFooter(report.fetchedAt, "경로 소요시간·거리·정류소 수는 BIS 경로 안내 값 · 실시간 도착은 각 승차 정류소 기준"),
  });
}

/** 지하철역 실시간 도착 카드 */
export function subwayStationCard(report) {
  if (report?.status === "none") {
    return new Card({
      title: "🚇 지하철역 검색",
      tone: "warn",
      body: `역을 찾지 못했어요: ${cut(String(report.query ?? ""), 60)}\n예: \`!지하철 동대구역\`, \`!지하철 반월당\``,
    });
  }
  if (report?.status === "ambiguous") {
    return new Card({
      title: "🚇 지하철역 검색",
      tone: "warn",
      body: `역이 여러 개예요: ${report.candidates.join(" / ")}\n\`3호선 서문시장\`처럼 호선을 붙여 주세요.`,
    });
  }
  const station = report.station;
  const arrivals = report.arrivals || { rows: [], rejected: 0, stale: 0 };
  const rows = arrivals.rows || [];
  const lines = rows.map(subwayArrivalText);
  if (!lines.length) lines.push("실시간 도착 정보 없음");
  if (arrivals.rejected || arrivals.stale) {
    lines.push(`※ 확인할 수 없거나 오래된 정보 ${arrivals.rejected + arrivals.stale}건은 표시하지 않음`);
  }
  const linesAt = [...new Set(station.entries.map((e) => e.line))].map((l) => `${l}호선`).join(" · ");
  const apiNames = [
    ...new Set(
      station.entries
        .map((e) => e.apiName)
        .filter(Boolean)
        .filter((n) => !station.name.startsWith(n) && !n.startsWith(station.name)),
    ),
  ];
  const body = `${linesAt}${apiNames.length ? ` · BIS 표기: ${apiNames.join(", ")}` : ""}`;
  return new Card({
    title: `🚇 ${stationTitle(station.name)} 실시간 도착`,
    tone: rows.length ? "ok" : "info",
    body,
    fields: [{ name: "🚇 도착 예정", value: lines.join("\n") }],
    footer: sourceFooter(report.fetchedAt || arrivals.fetchedAt, "역 도착 예정 정보 기준(열차 좌표 아님)"),
  });
}

/** 지하철 출발→도착 경로 카드 */
export function subwayTripCard(report) {
  const fields = [];
  const bodyParts = [];
  const legs = Array.isArray(report?.legs) ? report.legs : [];
  for (let i = 0; i < legs.length - 1; i++) {
    const a = legs[i];
    const b = legs[i + 1];
    bodyParts.push(
      a.to.name === b.from.name
        ? `환승: ${stationTitle(a.to.name)} (${a.line}호선 → ${b.line}호선)`
        : `환승: ${stationTitle(a.to.name)}(${a.line}호선) ↔ ${stationTitle(b.from.name)}(${b.line}호선)`,
    );
  }
  if (legs.length && !report.origin.entries.some((e) => e.id === legs[0].from.id)) {
    bodyParts.unshift(`출발역(${stationTitle(report.origin.name)})에서 ${legs[0].line}호선 ${stationTitle(legs[0].from.name)} 승강장으로 이동`);
  }
  if (legs.length && !report.destination.entries.some((e) => e.id === legs[legs.length - 1].to.id)) {
    bodyParts.push(`도착 후 ${stationTitle(legs[legs.length - 1].to.name)} 승강장에서 ${stationTitle(report.destination.name)} 쪽으로 이동`);
  }
  legs.forEach((leg, i) => {
    const liveLines = leg.live?.ok
      ? leg.live.rows.length
        ? leg.live.rows.map(subwayArrivalText)
        : ["실시간 도착 정보 없음"]
      : ["실시간 도착 정보 조회 실패"];
    fields.push({
      name: `${i + 1}. ${leg.line}호선 · ${stationTitle(leg.from.name)} → ${stationTitle(leg.to.name)}`,
      value: [`${leg.direction} 방면 · ${leg.stopCount}개 역`, `경유: ${formatPath(leg.path)}`, `실시간: ${liveLines.join(" / ")}`].join("\n"),
    });
  });
  return new Card({
    title: `🚇 ${stationTitle(report.origin.name)} → ${stationTitle(report.destination.name)}`,
    tone: "ok",
    body: bodyParts.join("\n"),
    fields,
    footer: sourceFooter(report.fetchedAt, "정거장 수는 노선 역 순서 기준 · 지하철은 역 도착 예정 정보(열차 좌표 아님)"),
  });
}

/** 주기적으로 보내는 대구 실시간 교통 카드 */
export function transitCard(report, { intervalHours = TRANSIT_DEFAULT_INTERVAL_HOURS } = {}) {
  const fields = [];
  let okSections = 0;
  let failSections = 0;
  for (const s of report?.busStops || []) {
    if (!s.ok) {
      failSections++;
      fields.push({ name: `🚏 ${s.label}`, value: `조회 실패: ${cut(String(s.error ?? "알 수 없는 오류"), 120)}` });
      continue;
    }
    okSections++;
    const routes = s.report.routes || [];
    const lines = routes.slice(0, BUS_STOP_LIMIT).map((g) => routeArrivalsLine(g));
    if (routes.length > BUS_STOP_LIMIT) lines.push(`… 외 ${routes.length - BUS_STOP_LIMIT}개 노선`);
    fields.push({ name: `🚏 ${s.label}`, value: lines.length ? lines.join("\n") : "도착 예정 정보 없음" });
  }
  for (const s of report?.subwayStations || []) {
    if (!s.ok) {
      failSections++;
      fields.push({ name: `🚇 ${s.label}`, value: `조회 실패: ${cut(String(s.error ?? "알 수 없는 오류"), 120)}` });
      continue;
    }
    okSections++;
    const arr = s.report;
    const rows = arr.rows || [];
    const lines = rows.map(subwayArrivalText);
    if (!lines.length) lines.push("실시간 도착 정보 없음");
    if (arr.rejected || arr.stale) lines.push(`※ 확인할 수 없거나 오래된 정보 ${arr.rejected + arr.stale}건 제외`);
    fields.push({ name: `🚇 ${s.label}`, value: lines.join("\n") });
  }
  if (!fields.length) fields.push({ name: "정보 없음", value: "표시할 교통 정보가 없습니다." });
  const interval = Math.max(1, Math.min(24, Math.floor(Number(intervalHours) || TRANSIT_DEFAULT_INTERVAL_HOURS)));
  return new Card({
    title: "🚌🚇 대구 실시간 교통",
    tone: failSections ? "warn" : okSections ? "ok" : "info",
    fields,
    footer: `출처: ${TRANSIT_SOURCE} · 조회 시각 ${kstDateTime(report.fetchedAt)} KST · ${interval}시간마다 자동 갱신 · 지하철은 역 도착 예정 정보(열차 좌표 아님)`,
  });
}
