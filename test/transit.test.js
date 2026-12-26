// 대구 버스·지하철 실시간 시험: BIS 응답 파싱, 정확성 검사(오래됨·시각 확인 불가·방향 불일치 제외),
// 정류소/노선/경로 검색, 디스코드 카드 만들기 (실제 인터넷 없이).
import test from "node:test";
import assert from "node:assert/strict";
import {
  busLookup, busRouteCard, busStopCard, busTripCard, fetchBusRoutePositions, fetchBusStopArrivals, fetchSubwayArrivals, fetchTransitReport,
  findSubwayStations, kstClock, parseBusStopConfig, parseClockSeconds, parseSubwayStationConfig, parseTripArgs, planBusTrip, planSubwayTrip,
  resolveSubwayStation, searchBusRoutes, searchBusStops, subwayStationCard, subwayStationReport, subwayTripCard, transitBucketKey, transitCard,
} from "../transit.js";
import { isCard } from "../ui.js";

const jsonRes = (obj, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
const good = (body) => jsonRes({ header: { success: true, resultCode: "0000", resultMsg: "성공" }, body });
const pathOf = (url) => new URL(String(url)).pathname.replace(/^\/dbms_web_api/, "");
const FIXED_NOW = () => new Date("2026-12-26T04:40:00.000Z"); // 2026-12-26 13:40:00 KST

test("교통 발송 구간·검색어 나누기·설정 읽기·시각 파싱", () => {
  assert.equal(transitBucketKey(new Date("2026-12-26T00:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:3"); // 09:00 KST
  assert.equal(transitBucketKey(new Date("2026-12-26T05:59:00Z"), 3, "Asia/Seoul"), "2026-12-26:4"); // 14:59 KST
  assert.equal(transitBucketKey(new Date("2026-12-26T06:00:00Z"), 3, "Asia/Seoul"), "2026-12-26:5"); // 15:00 KST
  assert.equal(transitBucketKey(new Date("2026-12-26T16:00:00Z"), 3, "Asia/Seoul"), "2026-12-27:0"); // 다음 날 01:00 KST
  assert.equal(transitBucketKey(new Date("2026-12-26T04:40:00Z"), 1, "Asia/Seoul"), "2026-12-26:13");
  assert.equal(transitBucketKey(new Date("2026-12-26T04:40:00Z"), 6, "Asia/Seoul"), "2026-12-26:2");
  assert.equal(transitBucketKey(new Date("2026-12-26T04:40:00Z"), 24, "Asia/Seoul"), "2026-12-26:0");
  assert.equal(transitBucketKey(new Date("2026-12-26T04:40:00Z"), 0, "Asia/Seoul"), transitBucketKey(new Date("2026-12-26T04:40:00Z"), 3, "Asia/Seoul"), "잘못된 간격은 기본 3시간");

  assert.deepEqual(parseTripArgs("동대구역 -> 반월당역"), { from: "동대구역", to: "반월당역" });
  assert.deepEqual(parseTripArgs("동대구역 → 반월당역"), { from: "동대구역", to: "반월당역" });
  assert.deepEqual(parseTripArgs("동대구역에서 반월당역까지"), { from: "동대구역", to: "반월당역" });
  assert.deepEqual(parseTripArgs("출발 동대구역 도착 반월당역"), { from: "동대구역", to: "반월당역" });
  assert.equal(parseTripArgs("동대구역"), null);
  assert.equal(parseTripArgs("   "), null);

  assert.equal(parseClockSeconds("133115"), 13 * 3600 + 31 * 60 + 15);
  assert.equal(parseClockSeconds("13:31:15"), 13 * 3600 + 31 * 60 + 15);
  assert.equal(parseClockSeconds("246000"), null);
  assert.equal(parseClockSeconds("bad"), null);
  assert.equal(parseClockSeconds(null), null);
  assert.equal(kstClock(new Date("2026-12-26T04:40:05Z")), "13:40:05");

  assert.deepEqual(parseBusStopConfig("동대구역=7011006700, 7011004000"), [
    { label: "동대구역", id: "7011006700" },
    { label: "정류소 7011004000", id: "7011004000" },
  ]);
  assert.throws(() => parseBusStopConfig("동대구역=abc"), /형식이 올바르지 않습니다/);
  assert.throws(() => parseBusStopConfig("1=101,2=102,3=103,4=104,5=105,6=106"), /5개 이하/);
  assert.deepEqual(parseSubwayStationConfig("동대구역=135, 반월당=130+230"), [
    { label: "동대구역", ids: ["135"] },
    { label: "반월당", ids: ["130", "230"] },
  ]);
  assert.deepEqual(parseSubwayStationConfig("135"), [{ label: "동대구역", ids: ["135"] }]);
  assert.throws(() => parseSubwayStationConfig("동대구역=13"), /역 ID가 올바르지 않습니다/);
  assert.throws(() => parseSubwayStationConfig("=135"), /형식이 올바르지 않습니다/);
});

test("버스 정류소 검색과 실시간 도착: BIS 값을 그대로 읽고 빠진 값은 지어내지 않는다", async () => {
  let calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: new URL(String(url)), opts });
    const p = pathOf(url);
    if (p === "/bs/search") {
      assert.equal(new URL(String(url)).searchParams.get("searchText"), "동대구역");
      return good([
        { bsId: "7011006800", bsNm: "동대구역건너", ngisXPos: "166300.5", ngisYPos: "364649.3", routeList: "156, 402" },
        { bsId: "7011006700", bsNm: "동대구역", ngisXPos: "166316.1", ngisYPos: "364702.2", routeList: "156, 402, 413", substIds: "135" },
        { bsId: "bad-id", bsNm: "망가진 정류소" },
        { bsId: "7011004000", bsNm: "동대구역복합환승센터앞" },
      ]);
    }
    if (p === "/realtime/arr2/7011006700") {
      return good({
        block: false,
        list: [
          {
            routeNo: "156",
            arrList: [
              { routeNo: "156", routeId: "3000156000", moveDir: "1", bsGap: 1, bsNm: "동대구역복합환승센터앞", arrState: "전", prevBsGap: 1, vhcNo2: "5051", busTCd2: "D" },
              { routeNo: "156", routeId: "3000156000", moveDir: "1", bsGap: 7, bsNm: "동촌유원지", arrState: "12분", prevBsGap: 3, vhcNo2: "5052", busTCd2: "N" },
              { routeNo: "156", bsNm: "" }, // 상태·위치 둘 다 없으면 넣지 않는다
            ],
          },
          { routeNo: "650", arrList: [{ arrState: "기점출발예정", bsNm: "13:35 기점출발예정", bsGap: -2 }] },
          { routeNo: "814", arrList: [] },
          { routeNo: "999", arrList: [{ arrState: "운행종료", bsNm: "운행종료", bsGap: null }] },
        ],
      });
    }
    throw new Error(`unexpected url ${url}`);
  };

  const stops = await searchBusStops("동대구역", { fetchImpl });
  assert.equal(calls[0].opts.headers["Accept-Language"], "ko-KR,ko;q=0.9");
  assert.deepEqual(stops.map((s) => s.id), ["7011006700", "7011006800", "7011004000"], "정확히 같은 이름이 먼저, 깨진 항목은 뺀다");
  assert.deepEqual(stops[0].substIds, ["135"]);

  const arrivals = await fetchBusStopArrivals("7011006700", { fetchImpl, now: FIXED_NOW });
  assert.equal(arrivals.stopId, "7011006700");
  assert.equal(arrivals.fetchedAt, "2026-12-26T04:40:00.000Z");
  const r156 = arrivals.routes.find((r) => r.routeNo === "156");
  assert.equal(r156.arrivals.length, 2);
  assert.deepEqual(
    { arrState: r156.arrivals[0].arrState, lastStop: r156.arrivals[0].lastStop, bsGap: r156.arrivals[0].bsGap, prevBsGap: r156.arrivals[0].prevBsGap, lowFloor: r156.arrivals[0].lowFloor },
    { arrState: "전", lastStop: "동대구역복합환승센터앞", bsGap: 1, prevBsGap: 1, lowFloor: true },
  );
  assert.equal(r156.arrivals[1].arrState, "12분");
  const r650 = arrivals.routes.find((r) => r.routeNo === "650");
  assert.equal(r650.arrivals[0].bsGap, -2, "음수 bsGap을 0으로 바꾸지 않는다");
  assert.equal(r650.arrivals[0].arrState, "기점출발예정");

  // 빠진 값을 0이나 null로 보여 주지 않는다
  const partial = await fetchBusStopArrivals("7011006700", {
    fetchImpl: async () => good({ list: [{ routeNo: "156", arrList: [{ arrState: "5분", bsNm: "어딘가" }] }] }),
    now: FIXED_NOW,
  });
  assert.equal(partial.routes[0].arrivals[0].bsGap, null);
  assert.equal(partial.routes[0].arrivals[0].prevBsGap, null);
  const partialCard = String(busStopCard({ stop: stops[0], report: partial, otherStops: stops.slice(1) }));
  assert.match(partialCard, /156: 5분 \(직전 어딘가\)/);
  assert.ok(!/null|undefined|NaN|0개소/.test(partialCard), "빠진 정류소 수를 0으로 지어내지 않는다");

  const card = busStopCard({ stop: stops[0], report: arrivals, otherStops: stops.slice(1) });
  assert.equal(isCard(card), true);
  assert.equal(card.title, "🚏 동대구역");
  const text = String(card);
  assert.match(text, /156: 전 \(1개소 전, 직전 동대구역복합환승센터앞\) \/ 12분 \(7개소 전, 직전 동촌유원지\)/);
  assert.match(text, /650: 13:35 기점출발예정/);
  assert.match(text, /814: 도착 예정 정보 없음/);
  assert.match(text, /🔎 다른 정류소/);
  assert.match(text, /출처: 대구광역시 버스정보시스템\(BIS\) · 조회 시각 2026-12-26 13:40:00 KST/);

  // 오류 응답·차단·형식 불일치는 거부한다
  await assert.rejects(() => fetchBusStopArrivals("7011006700", { fetchImpl: async () => good({ block: true, blockMsg: "점검 중", list: [] }) }), /점검 중/);
  await assert.rejects(() => fetchBusStopArrivals("7011006700", { fetchImpl: async () => good({ list: "nope" }) }), /형식이 올바르지 않습니다/);
  await assert.rejects(
    () => fetchBusStopArrivals("7011006700", { fetchImpl: async () => jsonRes({ header: { success: false, resultCode: "9002", resultMsg: "로그인하지 않았습니다." } }) }),
    /로그인하지 않았습니다/,
  );
  await assert.rejects(() => fetchBusStopArrivals("not-a-stop", { fetchImpl }), /정류소 ID가 올바르지 않습니다/);
  await assert.rejects(() => searchBusStops("   ", { fetchImpl }), /비어 있습니다/);
  await assert.rejects(() => searchBusStops("동대구역", { fetchImpl: async () => jsonRes({ header: { success: true, resultCode: "0000" }, body: {} }) }), /형식이 올바르지 않습니다/);
});

test("버스 노선 검색과 실시간 위치: 오래되었거나 시각을 확인할 수 없는 버스는 표시하지 않는다", async () => {
  // 노선 번호가 정확히 맞는 것만 남긴다 (급행1을 검색하면 급행10은 버린다)
  const routeSearch = await searchBusRoutes("급행1", {
    fetchImpl: async (url) => {
      assert.equal(pathOf(url), "/route/search");
      return good([
        { routeId: "1000010000", routeNo: "급행10", routeTCd: "1" },
        { routeId: "1000001000", routeNo: "급행1", routeTCd: "1" },
        { routeId: "3000999999", routeNo: "399", routeNote: "급행1 경유" },
      ]);
    },
  });
  assert.deepEqual(routeSearch.map((r) => r.routeNo), ["급행1"]);

  const stops = [
    { bsId: "7011004000", bsNm: "동대구역복합환승센터앞", moveDir: "1", seq: 15 },
    { bsId: "7011006700", bsNm: "동대구역", moveDir: "1", seq: 16 },
    { bsId: "7041054300", bsNm: "신흥버스", moveDir: "0", seq: 1 },
    { bsId: "7041036500", bsNm: "한국산업은행성서지점앞", moveDir: "0", seq: 2 },
  ];
  const positions = [
    { vhcNo: "대구70자 5051", bsId: "7011004000", moveDir: "1", arTime: "133500" }, // 5분 전: 표시
    { vhcNo: "대구70자 5052", bsId: "7011006700", moveDir: "1", arTime: "133000" }, // 10분 전: 표시
    { vhcNo: "대구70자 9999", bsId: "7011006700", moveDir: "1", arTime: "130000" }, // 40분 전: 오래됨 → 숨김
    { vhcNo: "대구70자 8888", bsId: "7011006700", moveDir: "1", arTime: "135500" }, // 15분 뒤: 시각 이상 → 숨김
    { vhcNo: "대구70자 7777", bsId: "7011006700", moveDir: "1", arTime: "bad" }, // 시각 확인 불가 → 숨김
    { vhcNo: "대구77자 1000", bsId: "7041054300", moveDir: "0", arTime: "133600" }, // 다른 방향: 표시
  ];
  const fetchImpl = async (url) => {
    const p = pathOf(url);
    if (p === "/route/info") return good({ routeId: "3000156000", routeNo: "156", stNm: "성서산업단지", edNm: "조일고등학교", avgTm: "평일 13분, 휴일 18분" });
    if (p === "/bs/route") return good(stops);
    if (p === "/bs/position") return good(positions);
    throw new Error(`unexpected ${p}`);
  };
  const report = await fetchBusRoutePositions("3000156000", { fetchImpl, now: FIXED_NOW });
  assert.equal(report.routeNo, "156");
  assert.equal(report.totalBuses, 6);
  assert.equal(report.shownBuses, 3);
  assert.equal(report.staleCount, 1);
  assert.equal(report.unverifiedCount, 2);
  const dir1 = report.directions.find((d) => d.moveDir === "1");
  assert.equal(dir1.from, "동대구역복합환승센터앞");
  assert.equal(dir1.to, "동대구역");
  assert.deepEqual(dir1.buses.map((b) => b.vehicleNo), ["대구70자 5051", "대구70자 5052"], "노선 순서대로 정렬");
  assert.equal(dir1.buses[0].currentStop, "동대구역복합환승센터앞");
  assert.equal(dir1.buses[0].nextStop, "동대구역");
  assert.equal(dir1.buses[0].reportTime, "13:35:00");
  const dir0 = report.directions.find((d) => d.moveDir === "0");
  assert.equal(dir0.buses[0].currentStop, "신흥버스");
  assert.equal(dir0.buses[0].nextStop, "한국산업은행성서지점앞");

  const card = busRouteCard({ routes: [report], fetchedAt: report.fetchedAt });
  assert.equal(isCard(card), true);
  assert.equal(card.title, "🚌 156번 실시간 버스 위치");
  const text = String(card);
  assert.match(text, /대구70자 5051 · 직전 동대구역복합환승센터앞 · 다음\(노선 순서\) 동대구역 · 시각 13:35:00/);
  assert.match(text, /\[신흥버스 → 한국산업은행성서지점앞\]/);
  assert.match(text, /오래되었거나 시각을 확인할 수 없는 위치 3대는 표시하지 않음/);
  assert.ok(!text.includes("9999") && !text.includes("8888") && !text.includes("7777"), "오래됐거나 확인할 수 없는 버스는 카드에도 넣지 않는다");
  assert.match(text, /조회 시각 2026-12-26 13:40:00 KST/);

  // 자정을 넘긴 위치 시각도 제대로 계산한다: 00:05 KST 기준 23:58은 7분 전
  const midnight = await fetchBusRoutePositions("3000156000", {
    fetchImpl: async (url) => {
      const p = pathOf(url);
      if (p === "/route/info") return good({ routeNo: "156" });
      if (p === "/bs/route") return good([{ bsId: "7011006700", bsNm: "동대구역", moveDir: "1", seq: 1 }]);
      return good([{ vhcNo: "대구70자 5051", bsId: "7011006700", moveDir: "1", arTime: "235800" }]);
    },
    now: () => new Date("2026-12-26T15:05:00Z"), // 2026-12-27 00:05 KST
  });
  assert.equal(midnight.shownBuses, 1);
  assert.equal(midnight.staleCount, 0);
  assert.equal(midnight.directions[0].buses[0].ageSec, 7 * 60);

  // 운행 중인 버스가 없으면 지어내지 않는다
  const emptyCard = String(
    busRouteCard({
      routes: [{ routeNo: "156", avgTm: null, directions: [], totalBuses: 0, shownBuses: 0, staleCount: 0, unverifiedCount: 0, fetchedAt: report.fetchedAt }],
      fetchedAt: report.fetchedAt,
    }),
  );
  assert.match(emptyCard, /운행 중인 버스 위치 정보 없음/);
  assert.ok(!/null|undefined|NaN/.test(emptyCard));
});

test("버스 검색과 출발→도착 경로: 정류소·노선을 구분하고 승차 정류소 실시간 도착을 붙인다", async () => {
  const searched = [];
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    searched.push(u);
    const p = pathOf(url);
    if (p === "/bs/search") {
      const q = u.searchParams.get("searchText");
      if (q === "동대구역") return good([{ bsId: "7011006700", bsNm: "동대구역", ngisXPos: "166316.1", ngisYPos: "364702.2" }]);
      if (q === "반월당역") return good([{ bsId: "7001001700", bsNm: "반월당역(1번출구)1", ngisXPos: "165000", ngisYPos: "364000" }]);
      return good([]);
    }
    if (p === "/route/search") return good([{ routeId: "3000156000", routeNo: "156", routeTCd: "3" }]);
    if (p === "/route/info") return good({ routeNo: "156", avgTm: "평일 13분, 휴일 18분" });
    if (p === "/bs/route") {
      return good([
        { bsId: "7011004000", bsNm: "동대구역복합환승센터앞", moveDir: "1", seq: 15 },
        { bsId: "7011006700", bsNm: "동대구역", moveDir: "1", seq: 16 },
      ]);
    }
    if (p === "/bs/position") return good([{ vhcNo: "대구70자 5051", bsId: "7011004000", moveDir: "1", arTime: "133500" }]);
    if (p === "/srcdstroute") {
      assert.equal(u.searchParams.get("srcBsID"), "7011006700");
      assert.equal(u.searchParams.get("dstBsID"), "7001001700");
      assert.equal(u.searchParams.get("srcXPos"), "166316.1");
      return good([
        {
          totalTime: "26분", totalDist: "4.5km", trans: "미환승", transCd: "N",
          list: [{ routeId: "3000805000", routeNo: "805", routeType: "간선", moveDir: "0", stBsId: "7011006800", stBsNm: "동대구역건너", edBsNm: "반월당역(1번출구)1", edBsId: "7001001700", time: "26분", gap: "12개소", dist: "4.5km" }],
        },
        {
          totalTime: "15분", totalDist: "3.1km", trans: "환승 1회", transCd: "T",
          list: [
            { routeId: "3000425000", routeNo: "425", routeType: "간선", moveDir: "1", stBsId: "7011003900", stBsNm: "동대구동화아이위시아파트앞", edBsNm: "동인찜갈비골목건너", edBsId: "7001011400", time: "9분", gap: "6개소", dist: "1.8km" },
            { routeId: "3000650005", routeNo: "650", routeType: "간선", moveDir: "0", stBsId: "7001011400", stBsNm: "동인찜갈비골목건너", edBsNm: "반월당역(1번출구)1", edBsId: "7001001700", time: "5분", gap: "2개소", dist: "1.2km" },
          ],
        },
        { totalTime: "30분", totalDist: "5km", trans: "미환승", list: [] },
        { totalTime: "99분", totalDist: "9km", trans: "미환승", list: [{ routeNo: "999", stBsId: "7011006800" }] }, // 네 번째는 자른다
      ]);
    }
    if (p === "/realtime/arr2/7011006700") {
      return good({ list: [{ routeNo: "156", arrList: [{ routeNo: "156", arrState: "전", bsNm: "동대구역복합환승센터앞", bsGap: 1 }] }] });
    }
    if (p === "/realtime/arr2/7011006800") {
      return good({
        list: [
          { routeNo: "805", arrList: [{ routeNo: "805", arrState: "3분", bsNm: "신암4동행정복지센터건너", bsGap: 4, prevBsGap: 3 }] },
          { routeNo: "999", arrList: [{ routeNo: "999", arrState: "1분", bsNm: "아무데나", bsGap: 1 }] },
        ],
      });
    }
    if (p === "/realtime/arr2/7011003900") return good({ list: [] });
    if (p === "/realtime/arr2/7001011400") {
      return good({ list: [{ routeNo: "650", arrList: [{ routeNo: "650", arrState: "5분", bsNm: "동인찜갈비골목건너", bsGap: 2 }] }] });
    }
    throw new Error(`unexpected ${p}`);
  };

  // 자동 검색: 정류소 이름은 정류소, 노선 번호는 노선 실시간 위치
  const stopResult = await busLookup("동대구역", { fetchImpl, now: FIXED_NOW });
  assert.equal(stopResult.kind, "stop");
  assert.equal(stopResult.stop.id, "7011006700");
  const routeResult = await busLookup("156", { fetchImpl, now: FIXED_NOW });
  assert.equal(routeResult.kind, "route");
  assert.equal(routeResult.routes[0].routeNo, "156");
  const none = await busLookup("없는정류소", { fetchImpl, now: FIXED_NOW });
  assert.equal(none.kind, "none");

  const report = await planBusTrip("동대구역", "반월당역", { fetchImpl, now: FIXED_NOW });
  assert.equal(report.options.length, 3, "BIS 경로는 앞의 3개만 보여 준다");
  assert.equal(report.originStop.id, "7011006700");
  assert.equal(report.destinationStop.id, "7001001700");
  const opt1 = report.options[0];
  assert.equal(opt1.legs[0].routeNo, "805");
  assert.equal(opt1.legs[0].live.ok, true);
  assert.equal(opt1.legs[0].live.arrivals[0].arrState, "3분");
  assert.equal(opt1.legs[0].live.arrivals[0].bsGap, 4);
  const opt2 = report.options[1];
  assert.equal(opt2.legs.length, 2);
  assert.deepEqual(opt2.legs[0].live.arrivals, [], "승차 정류소 응답에 그 노선이 없으면 지어내지 않는다");
  assert.equal(opt2.legs[1].live.arrivals[0].arrState, "5분");
  const opt3 = report.options[2];
  assert.deepEqual(opt3.legs, []);

  const card = busTripCard(report);
  assert.equal(isCard(card), true);
  assert.equal(card.title, "🚌 동대구역 → 반월당역(1번출구)1");
  const text = String(card);
  assert.match(text, /경로 1 · 소요 26분 · 4\.5km · 미환승/);
  assert.match(text, /805: 동대구역건너 → 반월당역\(1번출구\)1 \(약 26분, 12개소, 4\.5km\)/);
  assert.match(text, /실시간 805: 3분 \(4개소 전, 직전 신암4동행정복지센터건너\)/);
  assert.match(text, /경로 2 · 소요 15분 · 3\.1km · 환승 1회/);
  assert.match(text, /↳ 환승/);
  assert.match(text, /실시간 425: 도착 예정 정보 없음/);
  assert.match(text, /실시간 650: 5분 \(2개소 전, 직전 동인찜갈비골목건너\)/);
  assert.ok(!text.includes("999"), "네 번째 경로는 자른다");
  assert.match(text, /실시간 도착은 각 승차 정류소 기준/);
  assert.match(text, /조회 시각 2026-12-26 13:40:00 KST/);

  // 조회 실패는 카드에 '조회 실패'로 남기고 가짜 값을 넣지 않는다
  const failLive = await planBusTrip("동대구역", "반월당역", {
    fetchImpl: async (url) => {
      const p = pathOf(url);
      if (p === "/bs/search") {
        return good(new URL(String(url)).searchParams.get("searchText") === "동대구역"
          ? [{ bsId: "7011006700", bsNm: "동대구역", ngisXPos: "1", ngisYPos: "2" }]
          : [{ bsId: "7001001700", bsNm: "반월당역(1번출구)1", ngisXPos: "3", ngisYPos: "4" }]);
      }
      if (p === "/srcdstroute") {
        return good([{ totalTime: "10분", list: [{ routeNo: "805", stBsId: "7011006800", stBsNm: "A", edBsNm: "B" }] }]);
      }
      return jsonRes({}, 500);
    },
    now: FIXED_NOW,
  });
  assert.match(String(busTripCard(failLive)), /실시간 805: 조회 실패/);

  await assert.rejects(() => planBusTrip("없는정류소", "반월당역", { fetchImpl, now: FIXED_NOW }), /출발 정류소를 찾지 못했어요/);
  await assert.rejects(() => planBusTrip("동대구역", "동대구역", { fetchImpl, now: FIXED_NOW }), /같습니다/);
  await assert.rejects(() => planBusTrip("", "반월당역", { fetchImpl }), /모두 적어 주세요/);
});

test("지하철역 검색·실시간 도착: 현재 역명·별칭을 찾고 오래되거나 확인할 수 없는 정보는 표시하지 않는다", async () => {
  const dong = resolveSubwayStation("동대구역");
  assert.equal(dong.status, "ok");
  assert.equal(dong.station.name, "동대구역");
  assert.deepEqual(dong.station.entries.map((e) => e.id), ["135"]);
  const banwol = resolveSubwayStation("반월당");
  assert.deepEqual(banwol.station.entries.map((e) => [e.line, e.id]), [[1, "130"], [2, "230"]]);
  const cheongna = resolveSubwayStation("청라언덕역");
  assert.deepEqual(cheongna.station.entries.map((e) => [e.id, e.apiName]), [["229", "서문시장"]]);
  const seomun = resolveSubwayStation("서문시장");
  assert.deepEqual(seomun.station.entries.map((e) => [e.line, e.id]), [[3, "328"]], "현재 역명이 같은 옛 이름(2호선 서문시장)보다 우선");
  const seomun2 = resolveSubwayStation("2호선 서문시장");
  assert.deepEqual(seomun2.station.entries.map((e) => [e.line, e.id]), [[2, "229"]], "호선을 붙이면 2호선 청라언덕을 찾는다");
  assert.deepEqual(resolveSubwayStation("동구청").station.entries.map((e) => e.id), ["136"]);
  assert.deepEqual(resolveSubwayStation("큰고개").station.entries.map((e) => e.id), ["136"]);
  assert.deepEqual(resolveSubwayStation("대구").station.entries.map((e) => e.id), ["132"]);
  assert.equal(resolveSubwayStation("없는역").status, "none");
  assert.equal(resolveSubwayStation("").status, "none");
  const ambiguous = resolveSubwayStation("병원");
  assert.equal(ambiguous.status, "ambiguous");
  assert.ok(ambiguous.candidates.length > 1);
  assert.ok(findSubwayStations("신남").matches.every((m) => m.entry.id !== "229"), "헷갈리는 옛 이름 신남은 2호선 별칭으로 쓰지 않는다");

  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    assert.equal(pathOf(url), "/getSubwayArrInfo");
    assert.equal(u.searchParams.get("substIdList"), "135");
    return good([
      { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "0", atTm: "133950", stTm: "134015" },
      { substNm: "동대구역", subRouteId: "1", routeNote: "설화명곡", arTime: "5", atTm: "134500", stTm: "134525" },
      { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "30", atTm: "130000", stTm: "130025" }, // 40분 전: 오래됨
      { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "2", stTm: "134200" }, // atTm 없음: 확인 불가
      { substNm: "동대구역", subRouteId: "9", routeNote: "하양", arTime: "2", atTm: "134200" }, // 호선 이상
      { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "??", atTm: "134200" }, // 도착 시간 이상
    ]);
  };
  const arr = await fetchSubwayArrivals(["135"], { fetchImpl, now: FIXED_NOW });
  assert.deepEqual(arr.rows.map((r) => [r.line, r.direction, r.arMin, r.arrivalClock]), [
    [1, "설화명곡", 5, "13:45:00"],
    [1, "하양", 0, "13:39:50"],
  ]);
  assert.equal(arr.stale, 1);
  assert.equal(arr.rejected, 3);

  const report = await subwayStationReport("동대구역", { fetchImpl, now: FIXED_NOW });
  assert.equal(report.status, "ok");
  const card = subwayStationCard(report);
  assert.equal(isCard(card), true);
  assert.equal(card.title, "🚇 동대구역 실시간 도착");
  const text = String(card);
  assert.match(text, /1호선 설화명곡 방면 · 5분 후 도착 예정/);
  assert.match(text, /1호선 하양 방면 · 도착/);
  assert.match(text, /확인할 수 없거나 오래된 정보 4건은 표시하지 않음/);
  assert.match(text, /역 도착 예정 정보 기준\(열차 좌표 아님\)/);
  assert.match(text, /조회 시각 2026-12-26 13:40:00 KST/);
  assert.ok(!/null|undefined|NaN/.test(text));

  // 역 도착 정보가 비어 있으면 지어내지 않는다 (예: BIS가 하양역 도착 정보를 주지 않음)
  const empty = await subwayStationReport("하양역", { fetchImpl: async () => good([]), now: FIXED_NOW });
  const emptyText = String(subwayStationCard(empty));
  assert.match(emptyText, /실시간 도착 정보 없음/);
  assert.ok(!/\d+분 후/.test(emptyText));

  // BIS 표기가 다른 역은 그 사실을 함께 적는다
  const cheongnaCard = String(
    subwayStationCard({
      status: "ok",
      station: cheongna.station,
      arrivals: { rows: [{ line: 2, direction: "영남대", arMin: 3, arrivalClock: "13:43:00" }], rejected: 0, stale: 0, fetchedAt: "2026-12-26T04:40:00.000Z" },
      fetchedAt: "2026-12-26T04:40:00.000Z",
    }),
  );
  assert.match(cheongnaCard, /2호선 · BIS 표기: 서문시장/);
  assert.match(String(subwayStationCard({ status: "none", query: "없는역" })), /역을 찾지 못했어요/);
  assert.match(String(subwayStationCard({ status: "ambiguous", query: "역", candidates: ["1호선 A역", "2호선 B역"] })), /역이 여러 개예요/);
});

test("지하철 출발→도착 경로: 직행·환승 경로를 만들고 도착 방향 열차만 실시간으로 보여 준다", async () => {
  const responses = {
    135: [
      { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "2", atTm: "134200" }, // 반대 방향
      { substNm: "동대구역", subRouteId: "1", routeNote: "설화명곡", arTime: "3", atTm: "134300" },
    ],
    331: [
      { substNm: "명덕", subRouteId: "3", routeNote: "용지", arTime: "1", atTm: "134100" }, // 반대 방향
      { substNm: "명덕", subRouteId: "3", routeNote: "칠곡경대병원", arTime: "5", atTm: "134500" },
    ],
    328: [{ substNm: "서문시장", subRouteId: "3", routeNote: "용지", arTime: "3", atTm: "134300" }],
  };
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    assert.equal(pathOf(url), "/getSubwayArrInfo");
    const ids = u.searchParams.get("substIdList");
    return good(responses[ids] || []);
  };

  const direct = await planSubwayTrip("동대구역", "반월당", { fetchImpl, now: FIXED_NOW });
  assert.equal(direct.legs.length, 1);
  assert.equal(direct.legs[0].line, 1);
  assert.equal(direct.legs[0].direction, "설화명곡");
  assert.equal(direct.legs[0].stopCount, 5);
  assert.deepEqual(direct.legs[0].path, ["동대구역", "신천", "칠성시장", "대구역", "중앙로", "반월당"]);
  assert.deepEqual(direct.legs[0].live.rows.map((r) => [r.direction, r.arMin]), [["설화명곡", 3]], "반대 방향(하양) 열차는 뺀다");
  const directCard = subwayTripCard(direct);
  assert.equal(isCard(directCard), true);
  assert.equal(directCard.title, "🚇 동대구역 → 반월당역");
  const directText = String(directCard);
  assert.match(directText, /1호선 · 동대구역 → 반월당역/);
  assert.match(directText, /설화명곡 방면 · 5개 역/);
  assert.match(directText, /경유: 동대구역 → 신천역 → 칠성시장역 → 대구역 → 중앙로역 → 반월당역/);
  assert.match(directText, /실시간: 1호선 설화명곡 방면 · 3분 후 도착 예정/);
  assert.ok(!/실시간:[^\n]*하양 방면/.test(directText), "실시간 줄에 반대 방향 열차가 섞이지 않는다");
  assert.match(directText, /정거장 수는 노선 역 순서 기준/);

  const transfer = await planSubwayTrip("동대구역", "서문시장", { fetchImpl, now: FIXED_NOW });
  assert.equal(transfer.legs.length, 2);
  assert.deepEqual(transfer.legs.map((l) => [l.line, l.from.name, l.to.name, l.direction, l.stopCount]), [
    [1, "동대구역", "명덕", "설화명곡", 6],
    [3, "명덕", "서문시장", "칠곡경대병원", 3],
  ]);
  assert.deepEqual(transfer.legs[1].live.rows.map((r) => r.direction), ["칠곡경대병원"]);
  const transferText = String(subwayTripCard(transfer));
  assert.match(transferText, /환승: 명덕역 \(1호선 → 3호선\)/);
  assert.match(transferText, /2\. 3호선 · 명덕역 → 서문시장역/);
  assert.match(transferText, /실시간: 3호선 칠곡경대병원 방면 · 5분 후 도착 예정/);
  assert.ok(!/실시간:[^\n]*용지 방면/.test(transferText));

  // 2호선 청라언덕에서 3호선으로 갈아탈 때는 같은 환승역의 다른 승강장 이름을 알려 준다
  const cross = await planSubwayTrip("청라언덕", "명덕", { fetchImpl, now: FIXED_NOW });
  assert.equal(cross.legs.length, 1);
  assert.deepEqual([cross.legs[0].line, cross.legs[0].from.name, cross.legs[0].to.name], [3, "서문시장", "명덕"]);
  const crossText = String(subwayTripCard(cross));
  assert.match(crossText, /출발역\(청라언덕역\)에서 3호선 서문시장역 승강장으로 이동/);
  assert.match(crossText, /실시간: 3호선 용지 방면 · 3분 후 도착 예정/);

  // 실시간 조회가 실패해도 경로는 보여 주고 실패 사실을 적는다
  const failed = await planSubwayTrip("동대구역", "반월당", { fetchImpl: async () => jsonRes({}, 500), now: FIXED_NOW });
  assert.match(String(subwayTripCard(failed)), /실시간: 실시간 도착 정보 조회 실패/);

  await assert.rejects(() => planSubwayTrip("동대구역", "동대구역", { fetchImpl }), /같습니다/);
  await assert.rejects(() => planSubwayTrip("없는역", "반월당", { fetchImpl }), /출발역을 찾지 못했어요/);
  await assert.rejects(() => planSubwayTrip("병원", "반월당", { fetchImpl }), /출발역이 여러 개예요/);
  await assert.rejects(() => planSubwayTrip("", "반월당", { fetchImpl }), /모두 적어 주세요/);
});

test("주기 교통 카드: 버스 정류소와 지하철 역을 함께 보여 주고 일부 실패도 숨기지 않는다", async () => {
  const fetchImpl = async (url) => {
    const p = pathOf(url);
    if (p === "/realtime/arr2/7011006700") {
      return good({
        list: [
          { routeNo: "156", arrList: [{ routeNo: "156", arrState: "전", bsNm: "동대구역복합환승센터앞", bsGap: 1 }] },
          { routeNo: "814", arrList: [] },
        ],
      });
    }
    if (p === "/realtime/arr2/7011004000") return jsonRes({}, 503);
    if (p === "/getSubwayArrInfo") {
      assert.equal(new URL(String(url)).searchParams.get("substIdList"), "135");
      return good([
        { substNm: "동대구역", subRouteId: "1", routeNote: "하양", arTime: "3", atTm: "134300" },
        { substNm: "동대구역", subRouteId: "1", routeNote: "설화명곡", arTime: "0", atTm: "133950" },
      ]);
    }
    throw new Error(`unexpected ${p}`);
  };
  const report = await fetchTransitReport(
    {
      busStops: [{ label: "동대구역", id: "7011006700" }, { label: "동대구역복합환승센터앞", id: "7011004000" }],
      subwayStations: [{ label: "동대구역", ids: ["135"] }],
    },
    { fetchImpl, now: FIXED_NOW },
  );
  assert.deepEqual(report.busStops.map((s) => s.ok), [true, false]);
  assert.equal(report.subwayStations[0].ok, true);
  const card = transitCard(report, { intervalHours: 3 });
  assert.equal(isCard(card), true);
  assert.equal(card.title, "🚌🚇 대구 실시간 교통");
  assert.equal(card.tone, "warn", "일부 조회 실패는 warn");
  const text = String(card);
  assert.match(text, /🚏 동대구역/);
  assert.match(text, /156: 전 \(1개소 전, 직전 동대구역복합환승센터앞\)/);
  assert.match(text, /814: 도착 예정 정보 없음/);
  assert.match(text, /🚏 동대구역복합환승센터앞/);
  assert.match(text, /조회 실패: HTTP 503/);
  assert.match(text, /🚇 동대구역/);
  assert.match(text, /1호선 설화명곡 방면 · 도착/);
  assert.match(text, /1호선 하양 방면 · 3분 후 도착 예정/);
  assert.match(text, /출처: 대구광역시 버스정보시스템\(BIS\) · 조회 시각 2026-12-26 13:40:00 KST · 3시간마다 자동 갱신 · 지하철은 역 도착 예정 정보\(열차 좌표 아님\)/);
  assert.ok(!/null|undefined|NaN/.test(text));

  // 모두 성공하면 ok, 정보가 없으면 지어내지 않고 안내
  const okReport = await fetchTransitReport(
    { busStops: [{ label: "동대구역", id: "7011006700" }], subwayStations: [{ label: "하양역", ids: ["149"] }] },
    {
      fetchImpl: async (url) => (pathOf(url).startsWith("/realtime/arr2/") ? good({ list: [] }) : good([])),
      now: FIXED_NOW,
    },
  );
  const okCard = transitCard(okReport, { intervalHours: 6 });
  assert.equal(okCard.tone, "ok");
  assert.match(String(okCard), /도착 예정 정보 없음/);
  assert.match(String(okCard), /실시간 도착 정보 없음/);
  assert.match(String(okCard), /6시간마다 자동 갱신/);
});
