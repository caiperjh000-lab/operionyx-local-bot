// 날씨·교통 채널용 명령 시험: /날씨, /교통 슬래시 명령과 !날씨, !교통 명령이
// 실제 날씨(Open-Meteo)·교통(BIS) 응답을 카드로 만드는지 가짜 응답으로 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bot-weather-cmd-"));
fs.mkdirSync(path.join(tmp, "ws"));
Object.assign(process.env, {
  DISCORD_BOT_TOKEN: "test-token",
  ALLOWED_USER_IDS: "1",
  CLAUDE_BIN: process.execPath,
  STATE_DIR: path.join(tmp, "state"),
  WORKING_DIR: path.join(tmp, "ws"),
  REMOTE: "false",
  WEATHER_LOCATION: "Daegu",
  WEATHER_INTERVAL_HOURS: "3",
  WEATHER_CHANNEL_ID: "",
  TRANSIT_BUS_STOPS: "동대구역=7011006700",
  TRANSIT_SUBWAY_STATIONS: "동대구역=135",
  TRANSIT_INTERVAL_HOURS: "3",
  TRANSIT_CHANNEL_ID: "",
  UPDATE_CHANNEL_ID: "",
});
process.env.TOTP_SECRET = ""; // .env의 TOTP_SECRET이 테스트에 안 새게 빈 값으로 (delete는 loadEnvFile이 .env 값 가져와 잠김)
const { testEnv } = await import("../tools/test-env.mjs");
testEnv(); // .env 새짐 방지(시험이 이미 정한 값은 안 덮음): 백엔드·게스트 대화·기억 폴더·잠금
const bot = await import("../bot.js");

const jsonRes = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
const good = (body) => jsonRes({ header: { success: true, resultCode: "0000", resultMsg: "성공" }, body });
const pad2 = (n) => String(n).padStart(2, "0");

function weatherPayload() {
  const now = new Date(Date.now() + 9 * 3600_000); // KST
  const dateOf = (offsetDays) => {
    const d = new Date(now.getTime() + offsetDays * 86400_000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  };
  const curTime = `${dateOf(0)}T${pad2(now.getUTCHours())}:${pad2(now.getUTCMinutes())}`;
  const hourlyTime = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(now.getTime() + (i - 2) * 3600_000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:00`;
  });
  return {
    timezone: "Asia/Seoul",
    utc_offset_seconds: 32400,
    current_units: { temperature_2m: "°C", apparent_temperature: "°C", relative_humidity_2m: "%", precipitation: "mm", wind_speed_10m: "km/h" },
    current: { time: curTime, temperature_2m: 12.3, relative_humidity_2m: 40, apparent_temperature: 10.1, precipitation: 0, weather_code: 0, wind_speed_10m: 5.5 },
    hourly: {
      time: hourlyTime,
      temperature_2m: hourlyTime.map(() => 10),
      precipitation_probability: hourlyTime.map(() => 10),
      weather_code: hourlyTime.map(() => 0),
    },
    daily: {
      time: [dateOf(0), dateOf(1)],
      weather_code: [0, 0],
      temperature_2m_max: [15, 16],
      temperature_2m_min: [5, 6],
      precipitation_probability_max: [10, 20],
    },
  };
}

const GEO = {
  Busan: { results: [{ name: "부산광역시", admin1: "부산광역시", country: "대한민국", latitude: 35.1, longitude: 129.0, timezone: "Asia/Seoul" }] },
  Daegu: { results: [{ name: "대구광역시", admin1: "대구광역시", country: "대한민국", latitude: 35.87, longitude: 128.6, timezone: "Asia/Seoul" }] },
};

function fakeMessage(text, replies) {
  return {
    text,
    channelId: "cmd-test",
    authorId: "1",
    reply: async (t) => {
      replies.push(t);
      return t;
    },
    send: async (t) => {
      replies.push(t);
      return t;
    },
    typing: () => () => {},
  };
}

test("날씨·교통 슬래시 명령과 한국어 별칭이 등록되고 명령으로 바뀐다", () => {
  const cmds = bot.slashCommands({ totp: false, remote: false });
  const names = cmds.map((c) => c.name);
  for (const name of ["날씨", "교통", "버스", "지하철"]) assert.ok(names.includes(name), `${name} 슬래시 명령`);
  const weather = cmds.find((c) => c.name === "날씨");
  assert.deepEqual(weather.options.map((o) => [o.name, o.required]), [["지역", false]]);
  const transit = cmds.find((c) => c.name === "교통");
  assert.equal(transit.options, undefined);
  const t = (name, vals = {}) => bot.slashToText(name, (k) => vals[k] ?? "");
  assert.equal(t("날씨"), "!weather");
  assert.equal(t("날씨", { 지역: " 부산 " }), "!weather 부산");
  assert.equal(t("교통"), "!transit");
  assert.equal(t("버스", { 정류소: "동대구역" }), "!bus 동대구역");
  assert.equal(t("지하철", {}), "!subway");
  assert.equal(bot.normalizeCommand("!날씨"), "!weather");
  assert.equal(bot.normalizeCommand("!날씨 부산"), "!weather 부산");
  assert.equal(bot.normalizeCommand("!교통"), "!transit");
});

test("!날씨(/날씨): 지정한 지역과 설정 지역의 실시간 날씨를 명령 카드로 보여 준다", async (t) => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    calls.push(u);
    if (u.hostname === "geocoding-api.open-meteo.com") return jsonRes(GEO[u.searchParams.get("name")] || { results: [] });
    if (u.hostname === "api.open-meteo.com") return jsonRes(weatherPayload());
    throw new Error(`unexpected fetch ${u.hostname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const replies = [];
  await bot.handleMessage(fakeMessage("!날씨 부산", replies));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].title, "☀️ 부산광역시 실시간 날씨");
  const busanText = String(replies[0]);
  assert.match(busanText, /맑음 · \*\*12\.3°C\*\*/);
  assert.match(busanText, /출처: Open-Meteo · 관측 기준/);
  assert.match(busanText, /명령으로 조회/);
  assert.ok(!busanText.includes("3시간마다 자동 갱신"), "명령 조회 카드에는 자동 갱신 문구를 넣지 않는다");
  assert.equal(calls[0].searchParams.get("name"), "Busan", "한글 지역은 Open-Meteo 영문 지명으로 검색");

  await bot.handleMessage(fakeMessage("!날씨", replies));
  assert.equal(replies[1].title, "☀️ 대구광역시 실시간 날씨");
  assert.match(String(replies[1]), /명령으로 조회/);
  assert.equal(calls[2].searchParams.get("name"), "Daegu", "지역을 생략하면 설정한 WEATHER_LOCATION을 쓴다");

  // 지명을 찾지 못하면 지어내지 않고 오류를 알린다
  await bot.handleMessage(fakeMessage("!날씨 없는도시", replies));
  assert.match(String(replies[2]), /날씨 지역을 찾지 못했어요/);
});

test("!교통(/교통): 설정한 정류소·역의 대구 실시간 교통 카드를 보여 준다", async (t) => {
  const originalFetch = globalThis.fetch;
  const now = new Date(Date.now() + 9 * 3600_000);
  const future = new Date(now.getTime() + 5 * 60_000);
  const atTm = `${pad2(future.getUTCHours())}${pad2(future.getUTCMinutes())}${pad2(future.getUTCSeconds())}`;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/realtime/arr2/7011006700")) {
      return good({
        block: false,
        list: [{ routeNo: "156", arrList: [{ routeNo: "156", arrState: "3분", bsNm: "동대구역복합환승센터앞", bsGap: 4, prevBsGap: 3 }] }],
      });
    }
    if (u.pathname.endsWith("/getSubwayArrInfo")) {
      assert.equal(u.searchParams.get("substIdList"), "135");
      return good([{ substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "5", atTm }]);
    }
    throw new Error(`unexpected fetch ${u.hostname}${u.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const replies = [];
  await bot.handleMessage(fakeMessage("!교통", replies));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].title, "🚌🚇 대구 실시간 교통");
  const text = String(replies[0]);
  assert.match(text, /🚏 동대구역/);
  assert.match(text, /156: 3분 \(4개소 전, 직전 동대구역복합환승센터앞\)/);
  assert.match(text, /🚇 동대구역/);
  assert.match(text, /1호선 하양 방면 · 5분 후 도착 예정/);
  assert.match(text, /출처: 대구광역시 버스정보시스템\(BIS\) · 조회 시각 .* KST · 3시간마다 자동 갱신/);
});

test("!집(/집): 집 정류소를 등록하고 집 기준 버스 도착을 조회한다", async (t) => {
  const cmds = bot.slashCommands({ totp: false, remote: false });
  const homeCmd = cmds.find((c) => c.name === "집");
  assert.ok(homeCmd, "/집 슬래시 명령");
  assert.deepEqual(homeCmd.options.map((o) => o.name), ["등록", "보기", "버스", "삭제"]);
  const sl = (sub, vals = {}) => bot.slashToText("집", (k) => vals[k] ?? "", sub);
  assert.equal(sl("등록", { 정류소: " 동대구역 " }), "!home set 동대구역");
  assert.equal(sl("보기"), "!home");
  assert.equal(sl("버스"), "!home bus");
  assert.equal(sl("삭제"), "!home del");
  assert.equal(bot.normalizeCommand("!집"), "!home");
  assert.equal(bot.normalizeCommand("!집 등록 동대구역"), "!home set 동대구역");
  assert.equal(bot.normalizeCommand("!집 버스"), "!home bus");
  assert.equal(bot.normalizeCommand("!집 삭제"), "!home del");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/bs/search")) {
      assert.equal(u.searchParams.get("searchText"), "테스트정류소");
      return good([
        { bsId: "7000000001", bsNm: "테스트정류소", routeList: "156,402", ngisXPos: 1, ngisYPos: 2, substIds: "" },
        { bsId: "7000000002", bsNm: "테스트정류소건너", routeList: "156" },
      ]);
    }
    if (u.pathname.endsWith("/realtime/arr2/7000000001")) {
      return good({ block: false, list: [{ routeNo: "156", arrList: [{ routeNo: "156", arrState: "3분", bsNm: "테스트정류소앞", bsGap: 4, prevBsGap: 3 }] }] });
    }
    throw new Error(`unexpected fetch ${u.hostname}${u.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const replies = [];
  const send = async (text) => {
    const n = replies.length;
    await bot.handleMessage(fakeMessage(text, replies));
    return String(replies[n] ?? "");
  };
  assert.match(await send("!집"), /아직 등록된 집 정류소가 없어요/);
  assert.match(await send("!버스 집"), /아직 등록된 집 정류소가 없어요/);
  const registered = await send("!집 등록 테스트정류소");
  assert.match(registered, /집 정류소를 등록했어요: \*\*테스트정류소\*\* \(ID 7000000001\)/);
  assert.match(registered, /156,402/);
  const homeFile = path.join(tmp, "state", "home.json");
  assert.equal(JSON.parse(fs.readFileSync(homeFile, "utf8")).stop.id, "7000000001");
  assert.match(await send("!집"), /집 정류소: 테스트정류소/);
  const bus = await send("!집 버스");
  assert.match(bus, /🚏 테스트정류소/);
  assert.match(bus, /156: 3분 \(4개소 전, 직전 테스트정류소앞\)/);
  const bus2 = await send("!버스 집");
  assert.match(bus2, /🚏 테스트정류소/);
  assert.match(await send("!집 삭제"), /삭제했어요: 테스트정류소/);
  assert.equal(JSON.parse(fs.readFileSync(homeFile, "utf8")).stop, null);
  assert.match(await send("!집 버스"), /아직 등록된 집 정류소가 없어요/);
});

test("!정류장(/정류장): 지정 정류장을 등록·조회·삭제하고 !교통에 반영한다", async (t) => {
  const cmds = bot.slashCommands({ totp: false, remote: false });
  const stopsCmd = cmds.find((c) => c.name === "정류장");
  assert.ok(stopsCmd, "/정류장 슬래시 명령");
  assert.deepEqual(stopsCmd.options.map((o) => o.name), ["등록", "목록", "삭제"]);
  const sl = (sub, vals = {}) => bot.slashToText("정류장", (k) => vals[k] ?? "", sub);
  assert.equal(sl("등록", { 정류소: " 지정정류소 " }), "!stops add 지정정류소");
  assert.equal(sl("목록"), "!stops");
  assert.equal(sl("삭제", { 번호: 2 }), "!stops del 2");
  assert.equal(bot.normalizeCommand("!정류장"), "!stops");
  assert.equal(bot.normalizeCommand("!정류장 목록"), "!stops list");
  assert.equal(bot.normalizeCommand("!정류장 등록 지정정류소"), "!stops add 지정정류소");
  assert.equal(bot.normalizeCommand("!정류장 삭제 1"), "!stops del 1");
  assert.equal(bot.normalizeCommand("!지정정류장 등록 지정정류소"), "!stops add 지정정류소");

  const originalFetch = globalThis.fetch;
  const now = new Date(Date.now() + 9 * 3600_000);
  const future = new Date(now.getTime() + 5 * 60_000);
  const atTm = `${pad2(future.getUTCHours())}${pad2(future.getUTCMinutes())}${pad2(future.getUTCSeconds())}`;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/bs/search")) {
      assert.equal(u.searchParams.get("searchText"), "지정정류소");
      return good([{ bsId: "7000000010", bsNm: "지정정류소", routeList: "402", ngisXPos: 1, ngisYPos: 2, substIds: "" }]);
    }
    if (u.pathname.endsWith("/realtime/arr2/7011006700")) {
      return good({ block: false, list: [{ routeNo: "156", arrList: [{ routeNo: "156", arrState: "3분", bsNm: "동대구역복합환승센터앞", bsGap: 4, prevBsGap: 3 }] }] });
    }
    if (u.pathname.endsWith("/realtime/arr2/7000000010")) {
      return good({ block: false, list: [{ routeNo: "402", arrList: [{ routeNo: "402", arrState: "5분", bsNm: "지정정류소앞", bsGap: 3, prevBsGap: 2 }] }] });
    }
    if (u.pathname.endsWith("/getSubwayArrInfo")) {
      return good([{ substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "5", atTm }]);
    }
    throw new Error(`unexpected fetch ${u.hostname}${u.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const replies = [];
  const send = async (text) => {
    const n = replies.length;
    await bot.handleMessage(fakeMessage(text, replies));
    return String(replies[n] ?? "");
  };
  // 명령을 쓰기 전에는 .env 기본 정류소를 지정 정류장으로 보여 준다
  const initial = await send("!정류장");
  assert.match(initial, /지정 정류장 \(1\/5\)/);
  assert.match(initial, /동대구역/);
  const reg = await send("!정류장 등록 지정정류소");
  assert.match(reg, /지정 정류장에 등록했어요: \*\*지정정류소\*\* \(ID 7000000010\)/);
  assert.match(reg, /현재 지정 정류장: 2\/5/);
  const stopsFile = path.join(tmp, "state", "stops.json");
  const saved = JSON.parse(fs.readFileSync(stopsFile, "utf8"));
  assert.equal(saved.initialized, true);
  assert.deepEqual(saved.stops.map((s) => s.id), ["7011006700", "7000000010"]);
  assert.match(await send("!정류장 목록"), /지정정류소/);
  assert.match(await send("!정류장 등록 지정정류소"), /이미 지정 정류장에 등록되어 있어요/);
  const transit = await send("!교통");
  assert.match(transit, /🚏 동대구역/);
  assert.match(transit, /🚏 지정정류소/);
  assert.match(transit, /402: 5분/);
  const del1 = await send("!정류장 삭제 1");
  assert.match(del1, /동대구역/);
  assert.match(del1, /남은 정류장 1\/5/);
  const list2 = await send("!정류장");
  assert.doesNotMatch(list2, /동대구역/);
  assert.match(list2, /지정정류소/);
  assert.match(await send("!정류장 삭제 9"), /번호를 확인해 주세요/);
  const del2 = await send("!정류장 삭제 1");
  assert.match(del2, /지정정류소/);
  assert.deepEqual(JSON.parse(fs.readFileSync(stopsFile, "utf8")).stops, []);
  assert.match(await send("!정류장"), /등록된 지정 정류장이 없어요/);
});

test("!지하철(/지하철역): 지정 지하철역을 등록·조회·삭제하고 !교통에 반영한다", async (t) => {
  const cmds = bot.slashCommands({ totp: false, remote: false });
  const subwayCmd = cmds.find((c) => c.name === "지하철역");
  assert.ok(subwayCmd, "/지하철역 슬래시 명령");
  assert.deepEqual(subwayCmd.options.map((o) => o.name), ["등록", "목록", "삭제"]);
  const sl = (sub, vals = {}) => bot.slashToText("지하철역", (k) => vals[k] ?? "", sub);
  assert.equal(sl("등록", { 역: " 동대구역 " }), "!subway add 동대구역");
  assert.equal(sl("목록"), "!subway list");
  assert.equal(sl("삭제", { 번호: 2 }), "!subway del 2");
  assert.equal(bot.normalizeCommand("!지하철 등록 동대구역"), "!subway add 동대구역");
  assert.equal(bot.normalizeCommand("!지하철 목록"), "!subway list");
  assert.equal(bot.normalizeCommand("!지하철 삭제 1"), "!subway del 1");
  assert.equal(bot.normalizeCommand("!지하철역 등록 반월당"), "!subway add 반월당");
  assert.equal(bot.normalizeCommand("!지하철 동대구역"), "!subway 동대구역");

  const originalFetch = globalThis.fetch;
  const now = new Date(Date.now() + 9 * 3600_000);
  const future = new Date(now.getTime() + 5 * 60_000);
  const atTm = `${pad2(future.getUTCHours())}${pad2(future.getUTCMinutes())}${pad2(future.getUTCSeconds())}`;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/getSubwayArrInfo")) {
      const ids = u.searchParams.get("substIdList");
      if (ids === "135") return good([{ substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "5", atTm }]);
      if (ids === "130,230") {
        return good([
          { substNm: "반월당", subRouteId: "1", routeNote: "하양", arTime: "7", atTm },
          { substNm: "반월당", subRouteId: "2", routeNote: "영남대", arTime: "4", atTm },
        ]);
      }
      throw new Error(`unexpected subway ids ${ids}`);
    }
    throw new Error(`unexpected fetch ${u.hostname}${u.pathname}`);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const replies = [];
  const send = async (text) => {
    const n = replies.length;
    await bot.handleMessage(fakeMessage(text, replies));
    return String(replies[n] ?? "");
  };
  const initial = await send("!지하철 목록");
  assert.match(initial, /지정 지하철역 \(1\/5\)/);
  assert.match(initial, /동대구역/);
  const reg = await send("!지하철 등록 반월당");
  assert.match(reg, /지정 지하철역에 등록했어요: \*\*반월당\*\* \(1호선 \/ 2호선 · ID 130\+230\)/);
  assert.match(reg, /현재 지정 지하철역: 2\/5/);
  const subwayFile = path.join(tmp, "state", "subway.json");
  const saved = JSON.parse(fs.readFileSync(subwayFile, "utf8"));
  assert.equal(saved.initialized, true);
  assert.deepEqual(saved.stations.map((s) => s.ids), [["135"], ["130", "230"]]);
  assert.match(await send("!지하철 등록 반월당"), /이미 지정 지하철역에 등록되어 있어요/);
  assert.match(await send("!지하철 등록 없는역"), /지하철역을 찾지 못했어요/);
  const list = await send("!지하철 목록");
  assert.match(list, /동대구역/);
  assert.match(list, /반월당/);
  const transit = await send("!교통");
  assert.match(transit, /🚇 동대구역/);
  assert.match(transit, /🚇 반월당/);
  assert.match(transit, /1호선 하양 방면 · 7분 후 도착 예정/);
  assert.match(transit, /2호선 영남대 방면 · 4분 후 도착 예정/);
  const del1 = await send("!지하철 삭제 1");
  assert.match(del1, /동대구역/);
  assert.match(del1, /남은 역 1\/5/);
  const list2 = await send("!지하철 목록");
  assert.doesNotMatch(list2, /동대구역/);
  assert.match(list2, /반월당/);
  assert.match(await send("!지하철 삭제 9"), /번호를 확인해 주세요/);
  const del2 = await send("!지하철 삭제 1");
  assert.match(del2, /반월당/);
  assert.deepEqual(JSON.parse(fs.readFileSync(subwayFile, "utf8")).stations, []);
  assert.match(await send("!지하철 목록"), /등록된 지정 지하철역이 없어요/);
});
