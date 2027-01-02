// SQLite 저장 계층(store.js) 시험: 검토 이력·감시 등록부·전달 기록 왕복과 한도, 기존 JSON 1회 이관, 깨진 DB의 JSON 폴백.
// 내장 SQLite가 없는 Node(20)에서도 통과해야 한다 — 단정은 계층이 실제로 고른 저장 방식(store.kind)에 따라 나눈다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore, REVIEW_CAP, STORE_DB_NAME, DELIVERY_RECORD_KEEP_MS } from "../store.js";

/** 시험마다 새로 쓰는 임시 폴더 (createStore가 없으면 만들어 준다). */
let n = 0;
const tmpDir = () => path.join(os.tmpdir(), "op-store-test", `${process.pid}-${++n}`);

test("검토 이력을 쓰고 다시 읽는다", () => {
  const dir = tmpDir();
  const entries = [
    { at: 1, verdict: "ACCEPT" },
    { at: 2, verdict: "FIX" },
  ];
  const store = createStore({ stateDir: dir });
  store.saveReview(entries);
  assert.deepEqual(createStore({ stateDir: dir }).loadReview(), entries);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("검토 이력은 REVIEW_CAP만 남긴다", () => {
  const dir = tmpDir();
  const many = Array.from({ length: REVIEW_CAP + 50 }, (_, i) => ({ i }));
  const store = createStore({ stateDir: dir });
  store.saveReview(many);
  const got = createStore({ stateDir: dir }).loadReview();
  assert.equal(got.length, REVIEW_CAP);
  assert.equal(got[0].i, 50); // 가장 오래된 것은 버리고 가장 최근 것만 남긴다
  assert.equal(got[got.length - 1].i, many.length - 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("감시 등록부를 쓰고 다시 읽는다", () => {
  const dir = tmpDir();
  const watches = { "pr:1": { repo: "a/b" }, "mr:2": { repo: "c/d" } };
  const store = createStore({ stateDir: dir });
  store.saveWatches(watches);
  assert.deepEqual(createStore({ stateDir: dir }).loadWatches(), watches);
  store.saveWatches(null); // object가 아닌 것은 빈 등록부로 본다
  assert.deepEqual(store.loadWatches(), {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test("기존 review.json·watches.json을 한 번 이관한다", () => {
  const dir = tmpDir();
  const reviewData = [{ at: 1 }, { at: 2 }];
  const watchesData = { "pr:1": { x: 1 } };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "review.json"), JSON.stringify(reviewData, null, 2));
  fs.writeFileSync(path.join(dir, "watches.json"), JSON.stringify(watchesData, null, 2));
  const store = createStore({ stateDir: dir, backend: "sqlite" });
  assert.deepEqual(store.loadReview(), reviewData);
  assert.deepEqual(store.loadWatches(), watchesData);
  if (store.kind === "sqlite") {
    assert.ok(fs.existsSync(path.join(dir, STORE_DB_NAME)), "state.db가 생긴다");
    assert.ok(!fs.existsSync(path.join(dir, "review.json")), "이관한 review.json은 원래 자리에 두지 않는다");
    assert.ok(!fs.existsSync(path.join(dir, "watches.json")), "이관한 watches.json은 원래 자리에 두지 않는다");
    const keptReview = fs.readdirSync(dir).filter((f) => f.startsWith("review.json.imported-"));
    const keptWatches = fs.readdirSync(dir).filter((f) => f.startsWith("watches.json.imported-"));
    assert.equal(keptReview.length, 1, "원본 review.json을 .imported-*로 보존한다");
    assert.equal(keptWatches.length, 1, "원본 watches.json을 .imported-*로 보존한다");
    // 두 번째 계층은 표가 차 있어서 다시 옮기지 않는다
    const again = createStore({ stateDir: dir, backend: "sqlite" });
    assert.equal(again.kind, "sqlite");
    assert.deepEqual(again.loadReview(), reviewData);
    assert.deepEqual(again.loadWatches(), watchesData);
    assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith("review.json.imported-")).length, 1, "이관은 한 번만 한다");
  } else {
    assert.equal(store.kind, "json", "SQLite가 없으면 JSON 저장을 쓴다");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "review.json"), "utf8")), reviewData);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "watches.json"), "utf8")), watchesData);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("깨진 state.db가 있어도 JSON 저장으로 뜬다", () => {
  const dir = tmpDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, STORE_DB_NAME), "이건 SQLite가 아닙니다");
  const store = createStore({ stateDir: dir });
  assert.equal(store.kind, "json", "깨진 DB에서는 JSON 저장으로 폴백한다");
  store.saveReview([{ at: 9 }]);
  assert.deepEqual(store.loadReview(), [{ at: 9 }]);
  store.saveWatches({ a: { b: 1 } });
  assert.deepEqual(store.loadWatches(), { a: { b: 1 } });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("저장 계층은 폴더 정리를 막지 않는다 (DB 핸들을 쥐지 않음)", () => {
  const dir = tmpDir();
  const store = createStore({ stateDir: dir });
  store.saveReview([{ at: 1 }]);
  store.saveWatches({ a: { b: 1 } });
  store.loadReview();
  store.loadWatches();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(!fs.existsSync(dir), "열린 핸들 없이 폴더가 지워진다 (윈도우 EPERM 방지)");
});

test("깨진 review.json은 .broken-*로 남겨 두고 새로 시작한다", () => {
  const dir = tmpDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "review.json"), "{이건 JSON이 아닙니다");
  const store = createStore({ stateDir: dir, backend: "json" });
  assert.deepEqual(store.loadReview(), []);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith("review.json.broken-")).length, 1, "깨진 파일은 보존한다");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("전달 기록을 쓰고 다시 읽는다", () => {
  const dir = tmpDir();
  const now = Date.now();
  const store = createStore({ stateDir: dir });
  store.saveDelivery("sched:1:t0:0", { cursor: 2, chunks: 3, notBefore: now, at: now });
  store.saveDelivery("msg:2:3:0", { cursor: 1, chunks: 1, notBefore: now, at: now });
  // 같은 jobId를 다시 쓰면 제자리에서 고친다 — 다른 작업의 기록은 잃지 않는다
  store.saveDelivery("sched:1:t0:0", { cursor: 3, chunks: 3, notBefore: now, at: now });
  const got = createStore({ stateDir: dir }).loadDeliveries();
  assert.deepEqual(Object.keys(got).sort(), ["msg:2:3:0", "sched:1:t0:0"]);
  assert.equal(got["sched:1:t0:0"].cursor, 3, "덮어 쓴 기록이 제자리로 온다");
  assert.equal(got["sched:1:t0:0"].chunks, 3);
  assert.equal(got["msg:2:3:0"].chunks, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("7일이 지난 전달 기록은 읽을 때 걷어낸다", () => {
  const dir = tmpDir();
  const store = createStore({ stateDir: dir });
  store.saveDelivery("오래된", { cursor: 1, chunks: 1, notBefore: 1, at: 1 }); // 1ms 시각 — 이미 오래됨
  store.saveDelivery("fresh", { cursor: 1, chunks: 1, notBefore: Date.now(), at: Date.now() });
  const got = createStore({ stateDir: dir }).loadDeliveries();
  assert.deepEqual(Object.keys(got), ["fresh"], "오래된 기록만 걷힌다");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("기존 deliveries.json은 SQLite로 한 번 이관되고 원본은 .imported-*로 보존된다", () => {
  const dir = tmpDir();
  fs.mkdirSync(dir, { recursive: true });
  const rec = { cursor: 2, chunks: 3, notBefore: Date.now(), at: Date.now() };
  fs.writeFileSync(path.join(dir, "deliveries.json"), JSON.stringify({ "sched:old:0": rec }));
  const store = createStore({ stateDir: dir, backend: "sqlite" });
  assert.equal(store.loadDeliveries()["sched:old:0"].cursor, 2, "이관된 기록이 그대로 읽힌다");
  if (store.kind === "sqlite") {
    assert.ok(
      fs.readdirSync(dir).some((f) => f.startsWith("deliveries.json.imported-")),
      "원본 deliveries.json은 .imported-*로 보존된다",
    );
  } else {
    assert.equal(store.kind, "json", "SQLite가 없으면 JSON 저장을 쓴다");
    const kept = JSON.parse(fs.readFileSync(path.join(dir, "deliveries.json"), "utf8"));
    assert.equal(kept["sched:old:0"].cursor, 2, "JSON 폴백에서는 원본 파일을 그대로 쓴다");
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("JSON 폴백에서도 전달 기록 왕복이 된다 (Node 20 경로)", () => {
  const dir = tmpDir();
  const now = Date.now();
  const store = createStore({ stateDir: dir, backend: "json" });
  store.saveDelivery("sched:j:0", { cursor: 1, chunks: 2, notBefore: now, at: now });
  const got = createStore({ stateDir: dir, backend: "json" }).loadDeliveries();
  assert.equal(got["sched:j:0"].cursor, 1, "JSON 파일로 왕복된다");
  assert.equal(got["sched:j:0"].chunks, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});