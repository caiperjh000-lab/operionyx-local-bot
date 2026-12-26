// 실시간 날씨 시험: WMO 설명, 발송 구간 계산, 지명 검색·예보 파싱, 디스코드 카드 만들기 (실제 인터넷 없이).
import test from "node:test";
import assert from "node:assert/strict";
import { describeWeatherCode, fetchWeather, geocodeLocation, weatherBucketKey, weatherCard } from "../weather.js";
import { isCard } from "../ui.js";

const jsonRes = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });

const HOURLY_TIME = Array.from({ length: 48 }, (_, i) => `2026-12-${26 + Math.floor(i / 24)}T${String(i % 24).padStart(2, "0")}:00`);
const HOURLY_TEMP = HOURLY_TIME.map((_, i) => Math.round((-10 + i * 0.5) * 10) / 10);
const HOURLY_POP = HOURLY_TIME.map((_, i) => i % 100);
const HOURLY_CODE = HOURLY_TIME.map((_, i) => (i === 16 ? 61 : i === 19 ? 71 : 0));

const GEO = {
  results: [{ name: "서울특별시", admin1: "서울특별시", country: "대한민국", latitude: 37.566, longitude: 126.9784, timezone: "Asia/Seoul" }],
};
const FORECAST = {
  timezone: "Asia/Seoul",
  utc_offset_seconds: 32400,
  current_units: { temperature_2m: "°C", apparent_temperature: "°C", relative_humidity_2m: "%", precipitation: "mm", wind_speed_10m: "km/h" },
  current: { time: "2026-12-26T13:15", temperature_2m: -9.2, relative_humidity_2m: 33, apparent_temperature: -14.6, precipitation: 0, weather_code: 0, wind_speed_10m: 10.7 },
  hourly: { time: HOURLY_TIME, temperature_2m: HOURLY_TEMP, precipitation_probability: HOURLY_POP, weather_code: HOURLY_CODE },
  daily: {
    time: ["2026-12-26", "2026-12-27"],
    weather_code: [0, 73],
    temperature_2m_max: [-7.7, 0.3],
    temperature_2m_min: [-14.2, -11.4],
    precipitation_probability_max: [0, 76],
  },
};

test("날씨 코드 설명과 발송 구간(시간대 반영) 계산", () => {
  assert.deepEqual(describeWeatherCode(0), { label: "맑음", emoji: "☀️" });
  assert.deepEqual(describeWeatherCode("61"), { label: "약한 비", emoji: "🌦️" });
  assert.deepEqual(describeWeatherCode(95), { label: "뇌우", emoji: "⛈️" });
  assert.deepEqual(describeWeatherCode(999), { label: "알 수 없음", emoji: "🌡️" });

  // 한국 시간(UTC+9) 기준: 00:00Z = 09:00 KST → 3시간 구간 3
  assert.equal(weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:3");
  assert.equal(weatherBucketKey(new Date("2026-12-26T05:59:00Z"), 3, "Asia/Seoul"), "2026-12-26:4");
  assert.equal(weatherBucketKey(new Date("2026-12-26T06:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:5");
  assert.equal(weatherBucketKey(new Date("2026-12-26T16:00:00Z"), 3, "Asia/Seoul"), "2026-12-27:0", "한국 시간 자정이 지나면 날짜와 구간이 바뀜");
  assert.equal(weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 1, "Asia/Seoul"), "2026-12-26:9");
  assert.equal(weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 6, "Asia/Seoul"), "2026-12-26:1");
  assert.equal(weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 24, "Asia/Seoul"), "2026-12-26:0");
  assert.equal(weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 0, "Asia/Seoul"), weatherBucketKey(new Date("2026-12-26T00:00:00Z"), 3, "Asia/Seoul"), "잘못된 간격은 기본 3시간");
});

test("지명 검색: 한글 주요 도시는 영문으로 바꿔 검색하고, 결과가 없거나 실패하면 오류를 낸다", async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return jsonRes(GEO);
  };
  let r = await geocodeLocation("서울", { fetchImpl });
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.origin, "https://geocoding-api.open-meteo.com");
  assert.equal(u.searchParams.get("name"), "Seoul", "한글 '서울'은 영문 Seoul로 검색");
  assert.equal(u.searchParams.get("language"), "ko");
  assert.equal(u.searchParams.get("count"), "1");
  assert.deepEqual(r, { name: "서울특별시", admin1: "서울특별시", country: "대한민국", latitude: 37.566, longitude: 126.9784, timezone: "Asia/Seoul" });
  assert.equal(calls[0].opts.headers.Accept, "application/json");
  assert.ok(calls[0].opts.signal, "요청에 시간 제한 신호를 넘김");

  await geocodeLocation("부산광역시", { fetchImpl });
  assert.equal(new URL(calls[1].url).searchParams.get("name"), "Busan", "광역시 접미사를 떼고 영문으로");
  await geocodeLocation("Paris", { fetchImpl });
  assert.equal(new URL(calls[2].url).searchParams.get("name"), "Paris", "영문 지명은 그대로");

  await assert.rejects(() => geocodeLocation("   ", { fetchImpl }), /비어 있습니다/);
  await assert.rejects(() => geocodeLocation("없는도시", { fetchImpl: async () => jsonRes({ results: [] }) }), /찾지 못했어요/);
  await assert.rejects(() => geocodeLocation("Seoul", { fetchImpl: async () => jsonRes({}, 500) }), /HTTP 500/);
  await assert.rejects(() => geocodeLocation("Seoul", { fetchImpl: async () => jsonRes({ results: [{ name: "x" }] }) }), /찾지 못했어요/);
});

test("예보 가져오기: 현재·오늘·내일·다음 시간대를 뽑고 잘못된 응답은 거부한다", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith("https://geocoding-api.open-meteo.com/")) return jsonRes(GEO);
    if (String(url).startsWith("https://api.open-meteo.com/v1/forecast?")) return jsonRes(FORECAST);
    throw new Error(`unexpected url ${url}`);
  };
  const fixedNow = () => new Date("2026-12-26T04:20:00.000Z");
  const report = await fetchWeather("서울", { fetchImpl, now: fixedNow });
  assert.equal(calls.length, 2);
  const fu = new URL(calls[1]);
  assert.equal(fu.searchParams.get("latitude"), "37.566");
  assert.equal(fu.searchParams.get("longitude"), "126.9784");
  assert.match(fu.searchParams.get("current"), /temperature_2m/);
  assert.match(fu.searchParams.get("hourly"), /precipitation_probability/);
  assert.match(fu.searchParams.get("daily"), /temperature_2m_max/);
  assert.equal(fu.searchParams.get("timezone"), "auto");
  assert.equal(fu.searchParams.get("forecast_days"), "2");

  assert.equal(report.place, "서울특별시");
  assert.equal(report.admin1, "서울특별시");
  assert.equal(report.country, "대한민국");
  assert.equal(report.timezone, "Asia/Seoul");
  assert.equal(report.fetchedAt, "2026-12-26T04:20:00.000Z");
  assert.deepEqual(report.current, {
    time: "2026-12-26T13:15", temp: -9.2, apparent: -14.6, humidity: 33, precipitation: 0, wind: 10.7, code: 0, label: "맑음", emoji: "☀️",
  });
  assert.deepEqual(report.today, { date: "2026-12-26", code: 0, label: "맑음", emoji: "☀️", min: -14.2, max: -7.7, pop: 0 });
  assert.deepEqual(report.tomorrow, { date: "2026-12-27", code: 73, label: "눈", emoji: "❄️", min: -11.4, max: 0.3, pop: 76 });
  // 현재 시각(13시)에서 3·6·9시간 뒤를 고른다
  assert.deepEqual(report.hourly.map((h) => [h.time, h.hour, h.temp, h.pop, h.code, h.emoji]), [
    ["2026-12-26T16:00", "16시", HOURLY_TEMP[16], HOURLY_POP[16], 61, "🌦️"],
    ["2026-12-26T19:00", "19시", HOURLY_TEMP[19], HOURLY_POP[19], 71, "🌨️"],
    ["2026-12-26T22:00", "22시", HOURLY_TEMP[22], HOURLY_POP[22], 0, "☀️"],
  ]);

  // 현재 시각이 아직 없는 이른 시간이면 첫 시간대 기준으로 다음 시간들을 고른다
  const early = await fetchWeather("서울", {
    now: () => new Date("2026-12-25T15:10:00Z"),
    fetchImpl: async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ ...FORECAST, current: { ...FORECAST.current, time: "2026-12-26T00:05" } }),
  });
  assert.deepEqual(early.hourly.map((h) => h.hour), ["03시", "06시", "09시"]);

  // 응답 모양이 다르면 오류
  const badFetch = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ daily: { time: [] } });
  await assert.rejects(() => fetchWeather("서울", { fetchImpl: badFetch }), /형식이 올바르지 않습니다/);
});

test("정확한 자료만: 오래됐거나 시각을 확인할 수 없거나 단위가 다른 날씨는 거부한다", async () => {
  const fetchImpl = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes(FORECAST);
  // 관측 시각(13:15 KST = 04:15 UTC)보다 3시간 45분 지난 시점 → 오래된 자료
  await assert.rejects(() => fetchWeather("서울", { fetchImpl, now: () => new Date("2026-12-26T08:00:00Z") }), /오래된 자료로 표시하지 않습니다/);
  // 관측 시각보다 1시간 15분 이전 시점 → 시계가 맞지 않거나 미래 자료
  await assert.rejects(() => fetchWeather("서울", { fetchImpl, now: () => new Date("2026-12-26T03:00:00Z") }), /오래된 자료로 표시하지 않습니다/);
  // 3시간 이내(경계)는 통과
  const ok = await fetchWeather("서울", { fetchImpl, now: () => new Date("2026-12-26T07:15:00Z") });
  assert.equal(ok.place, "서울특별시");

  const noOffset = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ ...FORECAST, utc_offset_seconds: undefined });
  await assert.rejects(() => fetchWeather("서울", { fetchImpl: noOffset, now: () => new Date("2026-12-26T04:20:00Z") }), /관측 시각을 확인할 수 없어/);
  const badOffset = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ ...FORECAST, utc_offset_seconds: "not-a-number" });
  await assert.rejects(() => fetchWeather("서울", { fetchImpl: badOffset, now: () => new Date("2026-12-26T04:20:00Z") }), /관측 시각을 확인할 수 없어/);

  const badUnit = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ ...FORECAST, current_units: { ...FORECAST.current_units, temperature_2m: "°F" } });
  await assert.rejects(() => fetchWeather("서울", { fetchImpl: badUnit, now: () => new Date("2026-12-26T04:20:00Z") }), /단위가 예상과 달라/);
  const badWindUnit = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes({ ...FORECAST, current_units: { ...FORECAST.current_units, wind_speed_10m: "mp/h" } });
  await assert.rejects(() => fetchWeather("서울", { fetchImpl: badWindUnit, now: () => new Date("2026-12-26T04:20:00Z") }), /단위가 예상과 달라/);
});

test("날씨 카드: 현재·오늘·다음 시간대·내일과 출처·갱신 간격을 카드로 만든다", async () => {
  const fetchImpl = async (url) => String(url).includes("geocoding") ? jsonRes(GEO) : jsonRes(FORECAST);
  const report = await fetchWeather("서울", { fetchImpl, now: () => new Date("2026-12-26T04:20:00.000Z") });
  const card = weatherCard(report, { intervalHours: 3 });
  assert.equal(isCard(card), true);
  assert.equal(card.title, "☀️ 서울특별시 실시간 날씨");
  assert.equal(card.tone, "ok");
  assert.match(card.body, /맑음 · \*\*-9\.2°C\*\* \(체감 -14\.6°C\)/);
  assert.match(card.body, /습도 33% · 바람 10\.7 km\/h · 강수 0 mm/);
  const text = String(card);
  assert.match(text, /📅 오늘/);
  assert.match(text, /☀️ 맑음 · -14\.2°C ~ -7\.7°C · 강수확률 0%/);
  assert.match(text, /⏱️ 다음 시간대/);
  assert.match(text, /16시 🌦️ .*°C \(16%\) \/ 19시 🌨️ .*°C \(19%\) \/ 22시 ☀️ .*°C \(22%\)/);
  assert.match(text, /📅 내일/);
  assert.match(text, /❄️ 눈 · -11\.4°C ~ 0\.3°C · 강수확률 76%/);
  assert.match(text, /대한민국 · 출처: Open-Meteo · 관측 기준 2026-12-26 13:15 · 3시간마다 자동 갱신/);
  const embed = card.toEmbed();
  assert.equal(embed.title, "☀️ 서울특별시 실시간 날씨");
  assert.equal(embed.color, 0x3ba55d);

  // 비가 오면 warn 색, 내일 예보가 없으면 내일 항목을 빼고, 시간대 예보가 없으면 그 항목도 뺀다
  const rainy = { ...report, current: { ...report.current, code: 61, label: "약한 비", emoji: "🌦️" }, hourly: [], tomorrow: null };
  const rainCard = weatherCard(rainy, { intervalHours: 6 });
  assert.equal(rainCard.tone, "warn");
  assert.ok(rainCard.fields.every((f) => f.name !== "📅 내일" && f.name !== "⏱️ 다음 시간대"));
  assert.match(rainCard.footer, /6시간마다 자동 갱신/);
  assert.match(String(rainCard), /서울특별시, 대한민국|대한민국/);

  // 값이 빠진 자료는 지어내지 않고 "정보 없음"이라고 적는다
  const partial = {
    place: "테스트 지역", admin1: "", country: "",
    current: { time: "2026-12-26T13:15", temp: 1.5, apparent: null, humidity: null, precipitation: null, wind: null, code: null, label: "날씨 상태 정보 없음", emoji: "🌡️" },
    today: { date: "2026-12-26", code: null, label: "날씨 상태 정보 없음", emoji: "🌡️", min: null, max: null, pop: null },
    tomorrow: null,
    hourly: [{ time: "2026-12-26T16:00", hour: "16시", temp: null, pop: null, code: null, label: "알 수 없음", emoji: "🌡️" }],
  };
  const partialText = String(weatherCard(partial, { intervalHours: 3 }));
  assert.match(partialText, /날씨 상태 정보 없음 · \*\*1\.5°C\*\* \(체감 정보 없음\)/);
  assert.match(partialText, /습도 정보 없음 · 바람 정보 없음 · 강수 정보 없음/);
  assert.match(partialText, /기온 정보 없음 · 강수확률 정보 없음/);
  assert.match(partialText, /16시 🌡️ 정보 없음 · 강수확률 정보 없음/);
  assert.ok(!/null|undefined|NaN/.test(partialText), "빠진 값을 null·NaN으로 보여 주지 않음");
});
