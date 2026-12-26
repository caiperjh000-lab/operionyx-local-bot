// 실시간 날씨: Open-Meteo(무료, API 키 없음)에서 현재 날씨와 시간별·일별 예보를 받아 디스코드 카드로 만든다.
// 위치는 지명(기본 Seoul)으로 검색하고, 응답은 숫자와 짧은 설명만 골라 쓴다.
import { Card } from "./ui.js";

export const WEATHER_DEFAULT_LOCATION = "Seoul";
export const WEATHER_DEFAULT_INTERVAL_HOURS = 3;

// Open-Meteo 지명 검색은 한글 도시 이름을 잘 찾지 못해 주요 도시는 영문으로 바꿔 검색한다.
const LOCATION_ALIASES = {
  서울: "Seoul", 부산: "Busan", 인천: "Incheon", 대구: "Daegu", 대전: "Daejeon", 광주: "Gwangju", 울산: "Ulsan",
  세종: "Sejong", 수원: "Suwon", 제주: "Jeju", 춘천: "Chuncheon", 강릉: "Gangneung", 전주: "Jeonju", 청주: "Cheongju",
  포항: "Pohang", 창원: "Changwon", 여수: "Yeosu", 목포: "Mokpo", 안동: "Andong", 경주: "Gyeongju",
};

const WMO = {
  0: ["맑음", "☀️"],
  1: ["대체로 맑음", "🌤️"],
  2: ["구름 조금", "⛅"],
  3: ["흐림", "☁️"],
  45: ["안개", "🌫️"],
  48: ["서리 안개", "🌫️"],
  51: ["약한 이슬비", "🌦️"],
  53: ["이슬비", "🌦️"],
  55: ["강한 이슬비", "🌧️"],
  56: ["어는 이슬비", "🌧️"],
  57: ["강한 어는 이슬비", "🌧️"],
  61: ["약한 비", "🌦️"],
  63: ["비", "🌧️"],
  65: ["강한 비", "🌧️"],
  66: ["어는 비", "🌧️"],
  67: ["강한 어는 비", "🌧️"],
  71: ["약한 눈", "🌨️"],
  73: ["눈", "❄️"],
  75: ["강한 눈", "❄️"],
  77: ["눈 알갱이", "🌨️"],
  80: ["약한 소나기", "🌦️"],
  81: ["소나기", "🌧️"],
  82: ["강한 소나기", "⛈️"],
  85: ["약한 소낙눈", "🌨️"],
  86: ["강한 소낙눈", "❄️"],
  95: ["뇌우", "⛈️"],
  96: ["우박 동반 뇌우", "⛈️"],
  99: ["강한 우박 동반 뇌우", "⛈️"],
};

export function describeWeatherCode(code) {
  const hit = WMO[Number(code)];
  return hit ? { label: hit[0], emoji: hit[1] } : { label: "알 수 없음", emoji: "🌡️" };
}

/** 설정한 시간대 기준으로 intervalHours마다 바뀌는 발송 구간 키 (예: 3시간이면 0~2시, 3~5시 …). */
export function weatherBucketKey(date = new Date(), intervalHours = WEATHER_DEFAULT_INTERVAL_HOURS, timeZone = "Asia/Seoul") {
  const interval = Math.max(1, Math.min(24, Math.floor(Number(intervalHours) || WEATHER_DEFAULT_INTERVAL_HOURS)));
  const d = date instanceof Date ? date : new Date(date);
  let parts;
  try {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
  } catch {
    parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
        .formatToParts(d)
        .map((p) => [p.type, p.value]),
    );
  }
  const hour = Number(parts.hour) % 24;
  return `${parts.year}-${parts.month}-${parts.day}:${Math.floor(hour / interval)}`;
}

function searchName(location) {
  const raw = String(location ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  if (!raw) return "";
  if (LOCATION_ALIASES[raw]) return LOCATION_ALIASES[raw];
  const short = raw.replace(/\s*(특별시|광역시|시)$/u, "");
  if (LOCATION_ALIASES[short]) return LOCATION_ALIASES[short];
  return raw;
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
    const res = await fetchImpl(url, { headers: { Accept: "application/json", "User-Agent": "operionyx-local-bot/1.0" }, signal: ac.signal });
    if (!res?.ok) throw new Error(`HTTP ${res?.status ?? "?"}`);
    return await res.json();
  } catch (e) {
    if (signal?.aborted) throw e;
    if (ac.signal.aborted) throw new Error("날씨 서버 응답 시간 초과");
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function geocodeLocation(location, { fetchImpl = globalThis.fetch, signal, timeoutMs = 15000 } = {}) {
  const query = searchName(location);
  if (!query) throw new Error("날씨 지역이 비어 있습니다.");
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=ko&format=json`;
  const data = await getJson(url, { fetchImpl, signal, timeoutMs });
  const hit = Array.isArray(data?.results) ? data.results[0] : null;
  if (!hit || !Number.isFinite(Number(hit.latitude)) || !Number.isFinite(Number(hit.longitude))) {
    throw new Error(`날씨 지역을 찾지 못했어요: ${String(location).slice(0, 80)}`);
  }
  return {
    name: String(hit.name || location).slice(0, 80),
    admin1: String(hit.admin1 || "").slice(0, 80),
    country: String(hit.country || "").slice(0, 80),
    latitude: Number(hit.latitude),
    longitude: Number(hit.longitude),
    timezone: String(hit.timezone || "").slice(0, 60),
  };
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

/**
 * 날씨를 가져와 현재·오늘·내일·다음 시간대 예보를 돌려준다.
 * fetchImpl을 바꿔 끼울 수 있어 시험에서 실제 인터넷 없이 확인할 수 있다.
 */
export async function fetchWeather(location = WEATHER_DEFAULT_LOCATION, { fetchImpl = globalThis.fetch, signal, timeoutMs = 15000, now = () => new Date() } = {}) {
  const place = await geocodeLocation(location, { fetchImpl, signal, timeoutMs });
  const params = new URLSearchParams({
    latitude: String(place.latitude),
    longitude: String(place.longitude),
    current: "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m",
    hourly: "temperature_2m,precipitation_probability,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "2",
  });
  const data = await getJson(`https://api.open-meteo.com/v1/forecast?${params}`, { fetchImpl, signal, timeoutMs });
  const cur = data?.current;
  const daily = data?.daily;
  const hourly = data?.hourly;
  if (!cur || asNumber(cur.temperature_2m) === null || !Array.isArray(daily?.time) || daily.time.length === 0) {
    throw new Error("날씨 응답 형식이 올바르지 않습니다.");
  }
  const nowValue = typeof now === "function" ? now() : now;
  const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue ?? Date.now());
  const fetchedAt = nowDate.toISOString();
  // 표시할 단위와 API가 준 단위가 다르면 숫자를 잘못된 단위로 보여 줄 수 있으므로 거부한다.
  const cu = data?.current_units && typeof data.current_units === "object" ? data.current_units : {};
  for (const [key, expected] of [["temperature_2m", "°C"], ["apparent_temperature", "°C"], ["relative_humidity_2m", "%"], ["precipitation", "mm"], ["wind_speed_10m", "km/h"]]) {
    if (cu[key] !== undefined && String(cu[key]) !== expected) throw new Error(`날씨 단위가 예상과 달라 표시하지 않습니다 (${key}: ${String(cu[key]).slice(0, 20)})`);
  }
  // 현재 시각과 관측 시각이 너무 차이 나는 오래된 자료는 보내지 않는다.
  const offsetSec = asNumber(data?.utc_offset_seconds);
  const obsText = String(cur.time || "");
  const obsLocalMs = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(obsText) ? obsText : `${obsText}Z`);
  if (offsetSec === null || !Number.isFinite(obsLocalMs)) throw new Error("날씨 관측 시각을 확인할 수 없어 표시하지 않습니다.");
  const ageMs = nowDate.getTime() - (obsLocalMs - offsetSec * 1000);
  if (ageMs > 3 * 3600_000 || ageMs < -30 * 60_000) throw new Error("날씨 관측 시각이 현재와 차이가 커서 오래된 자료로 표시하지 않습니다.");
  const currentCode =
    cur.weather_code === null || cur.weather_code === undefined ? { label: "날씨 상태 정보 없음", emoji: "🌡️" } : describeWeatherCode(cur.weather_code);
  const dailyAt = (i) => {
    if (!Array.isArray(daily.time) || i >= daily.time.length) return null;
    const code = describeWeatherCode(daily.weather_code?.[i]);
    return {
      date: String(daily.time[i] || ""),
      code: asInt(daily.weather_code?.[i]),
      label: code.label,
      emoji: code.emoji,
      min: asNumber(daily.temperature_2m_min?.[i]),
      max: asNumber(daily.temperature_2m_max?.[i]),
      pop: asInt(daily.precipitation_probability_max?.[i]),
    };
  };
  const upcoming = [];
  if (Array.isArray(hourly?.time) && hourly.time.length) {
    const curHour = String(cur.time || "").slice(0, 13);
    let base = hourly.time.findIndex((t) => String(t).slice(0, 13) === curHour);
    if (base < 0) {
      const next = hourly.time.findIndex((t) => String(t).slice(0, 13) > curHour);
      base = next > 0 ? next - 1 : 0;
    }
    for (const step of [3, 6, 9]) {
      const j = base + step;
      if (j >= hourly.time.length) continue;
      const code = describeWeatherCode(hourly.weather_code?.[j]);
      upcoming.push({
        time: String(hourly.time[j]),
        hour: `${String(hourly.time[j]).slice(11, 13)}시`,
        temp: asNumber(hourly.temperature_2m?.[j]),
        pop: asInt(hourly.precipitation_probability?.[j]),
        code: asInt(hourly.weather_code?.[j]),
        label: code.label,
        emoji: code.emoji,
      });
    }
  }
  return {
    place: place.name,
    admin1: place.admin1,
    country: place.country,
    timezone: String(data.timezone || place.timezone || ""),
    fetchedAt,
    current: {
      time: String(cur.time || ""),
      temp: asNumber(cur.temperature_2m),
      apparent: asNumber(cur.apparent_temperature),
      humidity: asInt(cur.relative_humidity_2m),
      precipitation: asNumber(cur.precipitation),
      wind: asNumber(cur.wind_speed_10m),
      code: asInt(cur.weather_code),
      label: currentCode.label,
      emoji: currentCode.emoji,
    },
    today: dailyAt(0),
    tomorrow: dailyAt(1),
    hourly: upcoming,
  };
}

const fmtTemp = (v) => (asNumber(v) === null ? "정보 없음" : `${Number(v).toFixed(1).replace(/\.0$/, "")}°C`);
const dailyLine = (d) => {
  if (!d) return "";
  const range = d.min === null && d.max === null ? "기온 정보 없음" : `${fmtTemp(d.min)} ~ ${fmtTemp(d.max)}`;
  return `${d.emoji} ${d.label} · ${range}${d.pop === null ? " · 강수확률 정보 없음" : ` · 강수확률 ${d.pop}%`}`;
};

/** 날씨 보고서를 디스코드 카드로 만든다. 값이 없으면 지어내지 않고 "정보 없음"이라고 적는다. */
export function weatherCard(report, { intervalHours = WEATHER_DEFAULT_INTERVAL_HOURS, autoUpdate = true } = {}) {
  const cur = report.current;
  const isWet = cur.code !== null && cur.code >= 51 && cur.code <= 99;
  const tone = cur.code === 0 || cur.code === 1 ? "ok" : isWet ? "warn" : "info";
  const fields = [{ name: "📅 오늘", value: dailyLine(report.today) }];
  if (report.hourly.length) {
    fields.push({
      name: "⏱️ 다음 시간대",
      value: report.hourly
        .map((h) => `${h.hour} ${h.emoji} ${fmtTemp(h.temp)}${h.pop === null ? " · 강수확률 정보 없음" : ` (${h.pop}%)`}`)
        .join(" / "),
    });
  }
  if (report.tomorrow) fields.push({ name: "📅 내일", value: dailyLine(report.tomorrow) });
  const placeText = [report.place, report.admin1 && report.admin1 !== report.place ? report.admin1 : "", report.country].filter(Boolean).join(", ");
  const humidity = cur.humidity === null ? "습도 정보 없음" : `습도 ${cur.humidity}%`;
  const wind = asNumber(cur.wind) === null ? "바람 정보 없음" : `바람 ${cur.wind} km/h`;
  const precip = asNumber(cur.precipitation) === null ? "강수 정보 없음" : `강수 ${cur.precipitation} mm`;
  const apparent = cur.apparent === null ? "체감 정보 없음" : `체감 ${fmtTemp(cur.apparent)}`;
  return new Card({
    title: `${cur.emoji} ${report.place} 실시간 날씨`,
    tone,
    body: `${cur.label} · **${fmtTemp(cur.temp)}** (${apparent})\n${humidity} · ${wind} · ${precip}`,
    fields,
    footer: `${placeText ? `${placeText} · ` : ""}출처: Open-Meteo · 관측 기준 ${cur.time.replace("T", " ")} · ${autoUpdate ? `${intervalHours}시간마다 자동 갱신` : "명령으로 조회"}`,
  });
}
